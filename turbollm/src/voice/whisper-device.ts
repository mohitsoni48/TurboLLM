// Where the next whisper-server start runs, CPU or GPU, and why: one pure rule, so Settings → Voice can say what it
// will do before it does it (ADR-501). On a GPU with its own VRAM whisper takes only VRAM that is spare: it never makes
// room by moving the chat engine (ADR-457, ADR-460). A GPU that shares system memory has no VRAM figure to judge
// (ADR-503).
import type { SttDeviceReason, SttGpuMemory, SttServerSource } from '../contract/voice'

export type { SttDeviceReason }
export type SttDevice = 'gpu' | 'cpu'

export interface DeviceInput {
  /** `speechToText.gpu`. */
  gpuSetting: boolean
  /** From resolveWhisperServer: a managed or bundled server can run on the GPU only with its GPU build beside it. */
  server: { source: SttServerSource; gpuPath?: string }
  /** Why the GPU build was given up on this session, or null. */
  gpuFailure: string | null
  /** Whether the GPU has its own VRAM or shares system memory; null when not known, which is judged as dedicated. */
  memory: SttGpuMemory | null
  /** The most free VRAM on any card, in MB; null when it cannot be read. */
  freeVramMb: number | null
  modelVramMb: number
}

export interface DeviceChoice {
  device: SttDevice
  reason: SttDeviceReason
  /** Null on shared memory, which has no VRAM figure of its own. */
  freeVramMb: number | null
  needMb: number
  memory: SttGpuMemory | null
}

/** Room left for the chat engine between the VRAM reading and whisper's own allocation. */
export const RESERVE_MB = 256

export function chooseSttDevice(input: DeviceInput): DeviceChoice {
  const needMb = input.modelVramMb + RESERVE_MB
  const [device, reason] = decide(input, needMb)
  const freeVramMb = input.memory === 'shared' ? null : input.freeVramMb
  return { device, reason, freeVramMb, needMb, memory: input.memory }
}

function decide(input: DeviceInput, needMb: number): [SttDevice, SttDeviceReason] {
  if (!input.gpuSetting) return ['cpu', 'gpu_off']
  if (lacksGpuBuild(input.server)) return ['cpu', 'no_gpu_build']
  if (input.gpuFailure !== null) return ['cpu', 'gpu_failed']
  if (input.memory === 'shared') return ['gpu', 'ok']
  // No reading for a dedicated GPU (no reader for this vendor or OS, or it failed): the GPU is tried, and a run that
  // finds none falls back.
  if (input.freeVramMb === null) return ['gpu', 'vram_unknown']
  if (input.freeVramMb < needMb) return ['cpu', 'not_enough_vram']
  return ['gpu', 'ok']
}

/** TurboLLM's own builds are CPU builds unless a GPU build sits beside them. A custom or system binary's GPU support
 *  is unknown until it runs, so it is asked. */
function lacksGpuBuild(server: DeviceInput['server']): boolean {
  return (server.source === 'managed' || server.source === 'bundled') && server.gpuPath === undefined
}
