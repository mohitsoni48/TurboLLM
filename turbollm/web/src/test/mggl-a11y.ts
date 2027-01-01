// The accessible name a screen reader gives an element, read through Testing Library's role queries (their name
// computation follows the accessible name rules, aria-labelledby included), for the gallery's control checks.
import { queryAllByRole } from '@testing-library/react'

const CONTROL_ROLES = ['button', 'combobox', 'link', 'menuitem', 'menuitemradio']

/** The accessible name of `element`, which must be one of the interactive roles a gallery control takes. */
export function accessibleNameOf(element: HTMLElement): string {
  for (const role of CONTROL_ROLES) {
    let named: string | null = null
    queryAllByRole(element.ownerDocument.body, role, {
      name: (name, candidate) => {
        if (candidate === element) named = name
        return candidate === element
      },
    })
    if (named !== null) return named
  }
  throw new Error(`${element.tagName} has none of the roles ${CONTROL_ROLES.join(', ')}`)
}
