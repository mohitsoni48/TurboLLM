// Availability from configuration, health and link state (MGEN-C-002, MGEN-C-004, MGEN-C-006, MGEN-C-110), and
// whether a submission is accepted with it.

export const AVAILABILITY_STATES = [
  'not_configured',
  'stopped_startable',
  'starting',
  'ready',
  'unreachable',
  'forward_not_configured',
  'forward_unreachable',
  'forward_forbidden',
] as const
export type AvailabilityState = (typeof AVAILABILITY_STATES)[number]

export interface LinkFacts {
  isReachable: boolean
  supportsMedia: boolean
  grantsMediaGenerate: boolean
}

export type BackendSetup =
  | {
      backend: 'comfyui'
      address: string
      isLocal: boolean
      startCommand: string
      workingFolder: string
      health: 'answers' | 'silent'
      isStarting: boolean
    }
  | { backend: 'forward'; link: LinkFacts | null }

export function availabilityOf(setup: BackendSetup): AvailabilityState {
  return setup.backend === 'forward' ? forwardAvailability(setup.link) : comfyAvailability(setup)
}

/** Whether a ComfyUI that does not answer may be started (MGEN-C-003). */
export function canStartComfy(setup: { isLocal: boolean; startCommand: string; workingFolder: string }): boolean {
  return setup.isLocal && setup.startCommand.trim() !== '' && setup.workingFolder.trim() !== ''
}

/** `accepted`, or `refused:<category>` for states that refuse a submission without creating a job. */
export function submissionVerdict(state: string): string {
  return REFUSING_STATES.includes(state) ? `refused:${state}` : 'accepted'
}

export const REFUSING_STATES: readonly string[] = ['not_configured', 'forward_not_configured', 'forward_unreachable', 'forward_forbidden']

function comfyAvailability(setup: Extract<BackendSetup, { backend: 'comfyui' }>): AvailabilityState {
  if (setup.address.trim() === '') return 'not_configured'
  if (setup.health === 'answers') return 'ready'
  if (!canStartComfy(setup)) return 'unreachable'
  return setup.isStarting ? 'starting' : 'stopped_startable'
}

function forwardAvailability(link: LinkFacts | null): AvailabilityState {
  if (!link) return 'forward_not_configured'
  if (!link.isReachable || !link.supportsMedia) return 'forward_unreachable'
  return link.grantsMediaGenerate ? 'ready' : 'forward_forbidden'
}
