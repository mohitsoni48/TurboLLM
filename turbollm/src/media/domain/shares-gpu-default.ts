// Default of the setting `string:mgen.settings.shares_gpu` (MGEN-C-032.3): on when the ComfyUI address is on this
// machine, off otherwise, never for forwarding.

export function sharesGpuDefault(setup: { backend: string; address: string; thisMachine: string[] }): boolean {
  if (setup.backend !== 'comfyui') return false
  return isAddressOnThisMachine(setup.address, setup.thisMachine)
}

/** Whether an address names this machine: loopback, or one of this machine's own addresses. */
export function isAddressOnThisMachine(address: string, thisMachine: readonly string[]): boolean {
  const host = hostOf(address)
  if (host === null) return false
  if (host === 'localhost' || host === '::1' || host.startsWith('127.')) return true
  return thisMachine.includes(host)
}

function hostOf(address: string): string | null {
  try {
    return new URL(address).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  } catch (error) {
    if (error instanceof TypeError) return null
    throw error
  }
}
