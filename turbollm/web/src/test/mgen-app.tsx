// Renders the real web app shell (App.tsx: Shell, the one live event stream, the status query, the routes) over the
// fake daemon, the way a browser tab opens it. Settings is the real SettingsScreen; the other screens are light
// placeholders (mgen-placeholder-screens.tsx), because what the media generation status checks is the shell around
// them, on every screen of its navigation. The router is a MemoryRouter so a test can move between screens without
// a page load; `window.location` is kept in step because SettingsScreen reads its category from `?section=`.
import { QueryClientProvider } from '@tanstack/react-query'
import { act, configure, render, screen, waitFor } from '@testing-library/react'
import { type ReactNode, useEffect } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { expect } from 'vitest'
import { App } from '../App'
import { createQueryClient } from '../query-client'

/** Every screen of the app shell's navigation (Shell.tsx NAV). */
export const SHELL_SCREENS = ['/workspace/chat', '/models', '/engines', '/customize', '/settings'] as const

export interface RenderedApp {
  /** Moves to another screen inside the same page, as a nav link does. */
  navigateTo(path: string): Promise<void>
  /** The router's current path and query, as the page shows it. */
  location(): string
  unmount(): void
}

interface RouterHandle {
  navigate: (path: string) => void
  location: string
}

function RouterProbe({ onRoute }: { onRoute: (navigate: (path: string) => void, location: string) => void }) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  useEffect(() => onRoute(navigate, `${pathname}${search}`), [onRoute, navigate, pathname, search])
  return null
}

/** Opens the app at `path`. `wrap` puts providers around the whole app (a strings catalogue, for example). */
export async function renderApp(path: string, wrap: (app: ReactNode) => ReactNode = (app) => app): Promise<RenderedApp> {
  window.history.pushState({}, '', path)
  const handle: RouterHandle = { navigate: () => undefined, location: path }
  const onRoute = (navigate: (to: string) => void, location: string) => {
    handle.navigate = navigate
    handle.location = location
  }
  const queryClient = createQueryClient()
  const view = render(
    <QueryClientProvider client={queryClient}>
      {wrap(
        <MemoryRouter initialEntries={[path]}>
          <App />
          <RouterProbe onRoute={onRoute} />
        </MemoryRouter>,
      )}
    </QueryClientProvider>,
  )
  await waitForScreen()
  return {
    async navigateTo(next: string) {
      window.history.pushState({}, '', next)
      await act(async () => {
        handle.navigate(next)
      })
      // The router moves inside a transition: the old screen stays until the new one's code has loaded.
      await waitFor(() => expect(handle.location).toBe(next), { timeout: 15_000 })
      await waitForScreen()
    },
    location: () => handle.location,
    unmount: () => {
      view.unmount()
      queryClient.clear()
      window.history.replaceState({}, '', '/')
    },
  }
}

/** Waits until the routed screen's code has loaded and rendered (the shell shows a "Loading" spinner until then). */
export async function waitForScreen(): Promise<void> {
  await waitFor(
    () => {
      expect(document.querySelector('main')?.childElementCount ?? 0).toBeGreaterThan(0)
      expect(screen.queryByLabelText('Loading')).toBeNull()
    },
    { timeout: 15_000 },
  )
}

/** A node that a page load would remove: the checks' page-lifetime marker. */
export function placePageMarker(): HTMLElement {
  const marker = document.createElement('span')
  marker.setAttribute('data-page-marker', 'mgen')
  document.body.appendChild(marker)
  return marker
}

/** Makes a failed test-ID query report its message alone. The default prints the whole document, which for the
 *  full app with Settings open takes tens of seconds and buries the missing test ID. */
export function shortenElementErrors(): void {
  configure({ getElementError: (message) => new Error(message ?? 'element query failed') })
}
