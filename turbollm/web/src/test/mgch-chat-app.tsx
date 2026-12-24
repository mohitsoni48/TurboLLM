// Opens the real app at a chat (`/chat/:convId`, App.tsx: the real ChatScreen inside the real Shell, with the one
// live event stream) over the chat daemon (mgch-chat-daemon.ts), as a browser tab opens it. The app's other screens
// are the parent's light placeholders. Import this module before anything that imports the app: its `vi.mock`
// calls apply to every test file that imports it.
import { screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, vi } from 'vitest'
import { type RenderedApp, renderApp, shortenElementErrors } from './mgen-app'
import { type ChatDaemon, type ChatDaemonOptions, installChatDaemon } from './mgch-chat-daemon'

vi.mock('../screens/WorkspaceScreen', async () => (await import('./mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../screens/ModelsScreen', async () => (await import('./mgen-placeholder-screens')).placeholderScreen('ModelsScreen'))
vi.mock('../screens/EnginesScreen', async () => (await import('./mgen-placeholder-screens')).placeholderScreen('EnginesScreen'))
vi.mock('../screens/CustomizeScreen', async () => (await import('./mgen-placeholder-screens')).placeholderScreen('CustomizeScreen'))
vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))
vi.mock('../lib/pdf-extract', () => ({ extractPdfText: vi.fn() }))

shortenElementErrors()

export interface ChatApp {
  daemon: ChatDaemon
  app: RenderedApp
}

let open: ChatApp | null = null

/** Installs the chat daemon with `options`, lets `prepare` add chats and answers, then opens the app at `path`, inside
 *  `wrap` when given (a strings provider, for example). */
export async function openChatApp(path: string, options: ChatDaemonOptions = {}, prepare: (daemon: ChatDaemon) => void = () => {}, wrap?: (app: ReactNode) => ReactNode): Promise<ChatApp> {
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
  const daemon = installChatDaemon(options)
  prepare(daemon)
  const app = await renderApp(path, wrap)
  await waitFor(() => expect(daemon.requests.some((r) => r.path === '/api/v1/events')).toBe(true), { timeout: 15_000 })
  open = { daemon, app }
  return open
}

/** Unmounts the app and uninstalls the daemon; call in `afterEach`. */
export function closeChatApp(): void {
  open?.app.unmount()
  open?.daemon.uninstall()
  open = null
  localStorage.clear()
  for (const marker of document.querySelectorAll('[data-page-marker]')) marker.remove()
}

/** The element with test ID `id` (inside `within` when given), waiting for it. */
export async function findByTestId(id: string, options: { timeout?: number } = {}): Promise<HTMLElement> {
  return screen.findByTestId(id, undefined, { timeout: options.timeout ?? 10_000 })
}
