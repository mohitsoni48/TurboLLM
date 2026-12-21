// The browser driver's accessibility parts for the media generation a11y checks, on jsdom: a live region log
// (every announcement a screen reader would make, with its politeness) and keyboard focus walks. Accessible names
// and descriptions are asserted with jest-dom's toHaveAccessibleName and toHaveAccessibleDescription.
import type { UserEvent } from '@testing-library/user-event'

export interface Announcement {
  politeness: 'polite' | 'assertive'
  text: string
}

const LIVE_REGION = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]'

function politenessOf(region: Element): 'polite' | 'assertive' {
  const live = region.getAttribute('aria-live')
  if (live === 'assertive' || live === 'polite') return live
  return region.getAttribute('role') === 'alert' ? 'assertive' : 'polite'
}

/** The live region log: records the new text of a live region each time content inside an already present live
 *  region changes, which is when a screen reader announces it. A region added already holding its text is not
 *  announced by screen readers, so it is not recorded either. */
export function recordAnnouncements(root: Node = document.body): { announcements: Announcement[]; stop: () => void } {
  const announcements: Announcement[] = []
  const observer = new MutationObserver((mutations) => {
    const changed = new Set<Element>()
    for (const mutation of mutations) {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement
      const region = target?.closest(LIVE_REGION)
      if (region?.isConnected) changed.add(region)
    }
    for (const region of changed) {
      const text = (region.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (text) announcements.push({ politeness: politenessOf(region), text })
    }
  })
  observer.observe(root, { childList: true, characterData: true, subtree: true })
  return { announcements, stop: () => observer.disconnect() }
}

/** Presses Tab until `target` has focus, returning every element focused on the way (target last). Fails after
 *  `limit` presses, naming what had focus. */
export async function tabUntilFocused(user: UserEvent, target: Element, limit = 120): Promise<Element[]> {
  const visited: Element[] = []
  for (let press = 0; press < limit; press++) {
    await user.tab()
    const focused = document.activeElement
    if (focused) visited.push(focused)
    if (focused === target) return visited
  }
  throw new Error(`Tab never reached ${describeElement(target)}; focus went through ${visited.slice(-8).map(describeElement).join(' > ')}`)
}

/** The element a keyboard user lands on for a test ID: the element itself when it is focusable, otherwise its first
 *  focusable descendant. */
export function focusTarget(element: Element): HTMLElement {
  const focusable = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
  if (element.matches(focusable)) return element as HTMLElement
  const inner = element.querySelector<HTMLElement>(focusable)
  if (!inner) throw new Error(`${describeElement(element)} has no focusable element`)
  return inner
}

/** Every focusable element inside `container`, in document order. */
export function focusablesIn(container: Element): HTMLElement[] {
  const focusable = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
  return [...container.querySelectorAll<HTMLElement>(focusable)]
}

export function describeElement(element: Element): string {
  const id = element.getAttribute('data-testid')
  return `<${element.tagName.toLowerCase()}${id ? ` data-testid="${id}"` : ''}> "${(element.textContent ?? '').trim().slice(0, 40)}"`
}
