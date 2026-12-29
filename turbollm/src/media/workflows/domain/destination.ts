// Where a default's model file is downloaded to, or that it must be placed by hand (MGWF-C-028, MGWF-C-107). An
// address is on this computer when it is a loopback address, this computer's host name (any letter case, SF-32) or
// one of its own interface addresses. The install is the gate node's custom nodes folder's parent, else the ComfyUI
// working folder of Settings > ComfyUI (SF-29).

export interface DestinationRequest {
  comfyAddress: string
  hostName: string
  ownAddresses: readonly string[]
  gateCustomNodes: string | null
  installLocation: string | null
  file: { name: string; folderKind: string }
}

export type Destination = { route: 'download'; destination: string } | { route: 'manual'; reason: 'mgwf.manual.reason_remote' }

export const MANUAL_REMOTE: Destination = { route: 'manual', reason: 'mgwf.manual.reason_remote' }

export function modelDestination(request: DestinationRequest): Destination {
  const install = installFolder(request.gateCustomNodes, request.installLocation)
  if (install === null || !isOnThisComputer(request.comfyAddress, request.hostName, request.ownAddresses)) return MANUAL_REMOTE
  return { route: 'download', destination: [install, 'models', request.file.folderKind, request.file.name].join('/') }
}

/** The ComfyUI install folder, or null when TurboLLM knows none. */
export function installFolder(gateCustomNodes: string | null, installLocation: string | null): string | null {
  if (gateCustomNodes) return parentOf(withoutTrailingSlash(gateCustomNodes))
  if (installLocation) return withoutTrailingSlash(installLocation)
  return null
}

export function isOnThisComputer(address: string, hostName: string, ownAddresses: readonly string[]): boolean {
  const host = hostOf(address)
  if (host === null) return false
  if (host === 'localhost' || host === hostName.toLowerCase()) return true
  return isLoopback(host) || ownAddresses.some((own) => own.toLowerCase() === host)
}

function hostOf(address: string): string | null {
  try {
    return new URL(address).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  } catch {
    return null
  }
}

function isLoopback(host: string): boolean {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || host === '::1'
}

/** Both separators: a Windows daemon's gate folder is written with backslashes. */
function withoutTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/[\\/]+$/, '') : path
}

function parentOf(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (slash <= 0) return '/'
  // A drive's own root keeps its separator: `C:` alone names the drive's current folder, not its root.
  return /^[A-Za-z]:$/.test(path.slice(0, slash)) ? path.slice(0, slash + 1) : path.slice(0, slash)
}
