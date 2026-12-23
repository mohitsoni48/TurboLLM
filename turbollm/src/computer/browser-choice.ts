// Which installed browser a run uses. A profile keeps the browser that made it until the user clears it.
import type { BrowserId } from '../contract/computer'

export type HostOs = 'windows' | 'macos' | 'linux'

export interface BrowserChoice {
  browser: BrowserId | null
  text: 'no-browser' | 'browser-removed' | null
  missing?: BrowserId
}

const ORDER: Record<HostOs, readonly BrowserId[]> = {
  windows: ['chrome', 'edge', 'chromium'],
  macos: ['chrome', 'chromium', 'edge'],
  linux: ['chrome', 'chromium', 'edge'],
}

export function chooseBrowser(input: { os: HostOs; installed: readonly string[]; profileBrowser: string | null }): BrowserChoice {
  const supported = ORDER[input.os].filter((id) => input.installed.includes(id))
  if (supported.length === 0) return { browser: null, text: 'no-browser' }
  const owner = input.profileBrowser as BrowserId | null
  if (!owner) return { browser: supported[0], text: null }
  if (supported.includes(owner)) return { browser: owner, text: null }
  return { browser: null, text: 'browser-removed', missing: owner }
}
