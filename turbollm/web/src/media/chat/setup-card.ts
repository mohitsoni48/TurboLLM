// When a generation shows the setup card instead of a progress card, and what it says (MGCH-C-040, MGCH-C-041,
// MGCH-C-105): a setup refusal or setup failure carries the settings link for `not_configured` and
// `forward_not_configured`, and the parent's reason for the others. The panel shows the same card from the backend's
// availability before anything is submitted.

export type SetupAction = 'open_settings' | 'open_link_settings'

/** Where each setup action opens Settings: Network focused on its ComfyUI section, or Media generation for a link.
 *  The gallery's import refusal dialog opens the link settings too. */
export const SETTINGS_PATH: Record<SetupAction, string> = { open_settings: '/settings?section=network&focus=comfyui', open_link_settings: '/settings?section=media_generation' }

export interface SetupView {
  /** The parent's string key of the setup text, used when there is no reason to show. */
  key: string
  /** Show the parent's reason rather than the key's text. */
  usesReason: boolean
  action: SetupAction | null
}

const SETUP: Record<string, SetupView> = {
  not_configured: { key: 'mgen.setup.not_configured', usesReason: false, action: 'open_settings' },
  forward_not_configured: { key: 'mgen.setup.forward_not_configured', usesReason: false, action: 'open_link_settings' },
  backend_unreachable: { key: 'mgen.error.backend_unreachable', usesReason: true, action: null },
  backend_start_failed: { key: 'mgen.error.backend_start_failed', usesReason: true, action: null },
  forward_unreachable: { key: 'mgen.error.forward_unreachable', usesReason: true, action: null },
  forward_forbidden: { key: 'mgen.error.forward_forbidden', usesReason: true, action: null },
}

/** The setup card a failure category shows, or null when the category is not a setup one (a failed card or tool call). */
export function setupForCategory(category: string | undefined): SetupView | null {
  return (category && SETUP[category]) || null
}

/** The availability states the panel shows the setup card for, as the failure category whose text it shows. */
const AVAILABILITY_CATEGORY: Record<string, string> = {
  not_configured: 'not_configured',
  forward_not_configured: 'forward_not_configured',
  unreachable: 'backend_unreachable',
  forward_unreachable: 'forward_unreachable',
  forward_forbidden: 'forward_forbidden',
}

/** The category of the setup card the panel shows for `availability`, or null when Generate is usable. */
export function setupCategoryOfAvailability(availability: string | undefined): string | null {
  return (availability && AVAILABILITY_CATEGORY[availability]) || null
}
