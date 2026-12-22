// Which failure categories put a setup card in the reply, and what the panel shows for each availability
// (MGCH-C-040, MGCH-C-041, MGCH-C-105). Message and action are string keys the clients fill.

export type FailureSetupCard = { setupCard: false } | { setupCard: true; message: string; action: string | null; retry: true }

export type PanelSetup = { setupCard: false; generateEnabled: true } | { setupCard: true; generateEnabled: false; message: string; action: string | null }

const SETUP: Record<string, { message: string; action: string | null }> = {
  not_configured: { message: 'mgen.setup.not_configured', action: 'mgen.setup.open_settings' },
  forward_not_configured: { message: 'mgen.setup.forward_not_configured', action: 'mgen.setup.open_link_settings' },
  backend_unreachable: { message: 'mgen.error.backend_unreachable', action: null },
  backend_start_failed: { message: 'mgen.error.backend_start_failed', action: null },
  forward_unreachable: { message: 'mgen.error.forward_unreachable', action: null },
  forward_forbidden: { message: 'mgen.error.forward_forbidden', action: null },
}

/** The availability states that keep Generate enabled (the parent starts a stopped ComfyUI). */
const USABLE = new Set(['stopped_startable', 'starting', 'ready'])

/** Availability `unreachable` is the failure category `backend_unreachable`. */
const AVAILABILITY_CATEGORY: Record<string, string> = { unreachable: 'backend_unreachable' }

export function isSetupCategory(category: string): boolean {
  return category in SETUP
}

export function setupCardForFailure(category: string): FailureSetupCard {
  const setup = SETUP[category]
  return setup ? { setupCard: true, message: setup.message, action: setup.action, retry: true } : { setupCard: false }
}

export function setupCardForAvailability(availability: string): PanelSetup {
  const setup = USABLE.has(availability) ? undefined : SETUP[AVAILABILITY_CATEGORY[availability] ?? availability]
  if (!setup) return { setupCard: false, generateEnabled: true }
  return { setupCard: true, generateEnabled: false, message: setup.message, action: setup.action }
}
