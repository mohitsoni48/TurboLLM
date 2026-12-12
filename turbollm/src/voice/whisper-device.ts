// Where the next whisper-server start runs, CPU or GPU, and why: one pure rule, so Settings → Voice can say what it
// will do before it does it (ADR-501). Whisper takes only VRAM that is spare: it never makes room by moving the chat
// engine (ADR-457, ADR-460).
import type { SttDeviceReason, SttServerSource } from '../contract/voice'

export type { SttDeviceReason }
export type SttDevice = 'gpu' | 'cpu'

export interface DeviceInput {
  /** `speechToText.gpu`. */
  gpuSetting: boolean
  /** From resolveWhisperServer: a managed or bundled server can run on the GPU only with its GPU build beside it. */
  server: { source: SttServerSource; gpuPath?: string }
  /** Why the GPU build was given up on this session, or null. */
  gpuFailure: string | null
  /** The most free VRAM on any card, in MB; null when it cannot be read. */
  freeVramMb: number | null
  modelVramMb: number
}

export interface DeviceChoice {
  device: SttDevice
  reason: SttDeviceReason
  freeVramMb: number | null
  needMb: number
}

/** Room left for the chat engine between the VRAM reading and whisper's own allocation. */
export const RESERVE_MB = 256

export function chooseSttDevice(input: DeviceInput): DeviceChoice {
  const needMb = input.modelVramMb + RESERVE_MB
  const [device, reason] = decide(input, needMb)
  return { device, reason, freeVramMb: input.freeVramMb, needMb }
}

function decide(input: DeviceInput, needMb: number): [SttDevice, SttDeviceReason] {
  if (!input.gpuSetting) return ['cpu', 'gpu_off']
  if (lacksGpuBuild(input.server)) return ['cpu', 'no_gpu_build']
  if (input.gpuFailure !== null) return ['cpu', 'gpu_failed']
  // No reading (no nvidia-smi, an unknown vendor): the GPU is tried, and a run that finds none falls back.
  if (input.freeVramMb === null) return ['gpu', 'vram_unknown']
  if (input.freeVramMb < needMb) return ['cpu', 'not_enough_vram']
  return ['gpu', 'ok']
}

/** TurboLLM's own builds are CPU builds unless a GPU build sits beside them. A custom or system binary's GPU support
 *  is unknown until it runs, so it is asked. */
function lacksGpuBuild(server: DeviceInput['server']): boolean {
  return (server.source === 'managed' || server.source === 'bundled') && server.gpuPath === undefined
}
