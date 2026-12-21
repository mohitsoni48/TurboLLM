// Light stand-ins for the app's screens other than Settings, for `vi.mock` factories in the media generation shell
// tests: each renders one element named after the screen, so a test can tell which screen the shell shows.
import type { ReactElement } from 'react'

export function placeholderScreen(name: string): Record<string, () => ReactElement> {
  return { [name]: () => <div data-testid={`screen.${name}`} /> }
}
