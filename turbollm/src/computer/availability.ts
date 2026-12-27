// Whether Computer is offered, whether Start is available, and which texts show.
import type { ComputerText } from '../contract/computer'
import { chooseBrowser, type HostOs } from './browser-choice'

export interface AvailabilityInput {
  platform: HostOs | 'android'
  desktop: boolean
  enabled: boolean
  installed: readonly string[]
  profileBrowser: string | null
  /** The model in the primary slot. A linked machine's model is never consulted. */
  primary: { chat: boolean; vision: boolean } | null
}

export interface Availability {
  offered: boolean
  startAvailable: boolean
  texts: ComputerText[]
}

export function hasDesktopSession(platform = process.platform, env = process.env): boolean {
  // On Linux the daemon needs a graphical session, not just an installed executable.
  // Display reachability and browser sandbox startup are still checked by the browser itself.
  return platform !== 'linux' || Boolean(env.DISPLAY?.trim() || env.WAYLAND_DISPLAY?.trim())
}

export function evaluateAvailability(input: AvailabilityInput): Availability {
  const { platform } = input
  if (!input.enabled || platform === 'android') return { offered: false, startAvailable: false, texts: [] }
  if (!input.desktop) return { offered: true, startAvailable: false, texts: ['no-desktop'] }
  const choice = chooseBrowser({ os: platform, installed: input.installed, profileBrowser: input.profileBrowser })
  const blocking: ComputerText[] = []
  if (choice.text) blocking.push(choice.text)
  if (!input.primary?.chat) blocking.push('no-model')
  if (blocking.length > 0) return { offered: true, startAvailable: false, texts: blocking }
  return { offered: true, startAvailable: true, texts: input.primary?.vision ? [] : ['no-vision'] }
}
