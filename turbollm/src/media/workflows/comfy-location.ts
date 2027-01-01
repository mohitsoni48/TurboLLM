// Where TurboLLM may place ComfyUI's model files (MGWF-C-028, SF-29, SF-32): the install folder it knows (the gate
// node's folder's parent, else Settings > ComfyUI's working folder), and only while ComfyUI's address names this
// computer. Read from config on every call, so a changed address or folder applies at once.
import { hostname, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { installFolder, isOnThisComputer } from './domain/destination'

export interface ComfySettings {
  url: string
  gatePath: string
  workingFolder: string
}

export interface ComfyLocation {
  /** ComfyUI's `models/` folder on this computer, or null when TurboLLM cannot place files (remote or unknown). */
  modelsDir(): string | null
  /** Whether ComfyUI runs on this computer and TurboLLM knows its install folder. */
  isLocal(): boolean
}

export function comfyLocation(settings: () => ComfySettings): ComfyLocation {
  const modelsDir = (): string | null => {
    const s = settings()
    // gatePath is the gate node's own folder, `<install>/custom_nodes/turbollm_gate`.
    const install = installFolder(s.gatePath ? dirname(s.gatePath) : null, s.workingFolder || null)
    if (install === null || !isOnThisComputer(s.url, hostname(), ownAddresses())) return null
    return join(install, 'models')
  }
  return { modelsDir, isLocal: () => modelsDir() !== null }
}

function ownAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => entry.address))
}
