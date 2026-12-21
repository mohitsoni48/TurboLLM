// The resolved setting "ComfyUI shares this computer's GPU" (MGEN-C-032.3): the stored choice, or, while none is
// stored, on for a ComfyUI address on this computer and off otherwise.
import { networkInterfaces } from 'node:os'
import { type Config, type DeepReadonly, mediaGenerationOf } from '../config/config'
import { sharesGpuDefault } from './domain/shares-gpu-default'

export function resolvedSharesGpu(c: DeepReadonly<Config>): boolean {
  const media = mediaGenerationOf(c)
  if (media.sharesGpu !== null) return media.sharesGpu
  return sharesGpuDefault({ backend: media.backend === 'forward' ? 'forward' : 'comfyui', address: c.comfyui.url, thisMachine: thisMachineAddresses() })
}

/** This computer's own interface addresses. */
export function thisMachineAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .map((entry) => entry.address.toLowerCase())
}
