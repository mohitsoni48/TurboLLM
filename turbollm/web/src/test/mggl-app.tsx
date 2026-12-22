// Opens the real app (App.tsx: Shell, the one live event stream, the routes, the real workspace screens) over the
// gallery daemon (mggl-gallery-daemon.ts), as a browser tab opens it, at `/workspace/media`, a viewer address or a
// chat. A second tab is a second app instance in the same document with its own query cache and its own event stream,
// as two browser tabs on one daemon are; each is read through `within(tab.root)`. Screens the gallery never touches
// (Models, Engines, Customize) are the parent's light placeholders. Import this module before anything that imports
// the app: its `vi.mock` calls apply to every test file that imports it.
//
// Layout: jsdom lays nothing out, so the browser's layout is stood in for here, the same for every implementation.
// `mggl.grid` is the scrolling element, 1280 by 800, holding tiles in rows of GRID_COLUMNS, each row ROW_HEIGHT tall,
// in document order; anything else inside the grid after the last tile (an end-of-list sentinel) sits below the last
// row. `getBoundingClientRect` answers from that layout, the grid's `scrollTop`, `clientHeight` and `scrollHeight`
// follow it, and `IntersectionObserver` reports intersections from it (with its `rootMargin`), so a grid that pages
// and loads thumbnails by observer and one that does so by scroll position both see the same page.
import { QueryClientProvider } from '@tanstack/react-query'
import { act, configure, render, screen, waitFor, within } from '@testing-library/react'
import { type ReactNode, useEffect } from 'react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { expect, vi } from 'vitest'
import { App } from '../App'
import { createQueryClient } from '../query-client'
import { type GalleryDaemon, type GalleryDaemonOptions, installGalleryDaemon } from './mggl-gallery-daemon'

vi.mock('../screens/ModelsScreen', async () => (await import('./mgen-placeholder-screens')).placeholderScreen('ModelsScreen'))
vi.mock('../screens/EnginesScreen', async () => (await import('./mgen-placeholder-screens')).placeholderScreen('EnginesScreen'))
vi.mock('../screens/CustomizeScreen', async () => (await import('./mgen-placeholder-screens')).placeholderScreen('CustomizeScreen'))
vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))
vi.mock('../lib/pdf-extract', () => ({ extractPdfText: vi.fn() }))

configure({ getElementError: (message) => new Error(message ?? 'element query failed') })

export const GRID_COLUMNS = 6
export const ROW_HEIGHT = 200
export const VIEWPORT = { width: 1280, height: 800 }

export interface Tab {
  root: HTMLElement
  navigateTo(path: string): Promise<void>
  back(): Promise<void>
  location(): string
  unmount(): void
}

export interface GalleryApp {
  daemon: GalleryDaemon
  tab: Tab
  /** Links clicked to save a file: each anchor's href and download attribute at the moment it was clicked. */
  savedLinks: { href: string; download: string | null }[]
}

let open: { daemon: GalleryDaemon; tabs: Tab[]; restore: (() => void)[] } | null = null

function RouterProbe({ onRoute }: { onRoute: (navigate: ReturnType<typeof useNavigate>, location: string) => void }) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  useEffect(() => onRoute(navigate, `${pathname}${search}`), [onRoute, navigate, pathname, search])
  return null
}

/** Renders one tab of the app at `path`; `wrap` puts providers around it (a strings catalogue, for example). */
export async function openTab(path: string, wrap: (app: ReactNode) => ReactNode = (app) => app): Promise<Tab> {
  window.history.pushState({}, '', path)
  const handle: { navigate: ReturnType<typeof useNavigate> | null; location: string } = { navigate: null, location: path }
  const onRoute = (navigate: ReturnType<typeof useNavigate>, location: string) => {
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
  const root = view.container
  await waitForMain(root)
  const tab: Tab = {
    root,
    async navigateTo(next: string) {
      await act(async () => {
        handle.navigate?.(next)
      })
      await waitFor(() => expect(handle.location).toBe(next), { timeout: 15_000 })
      await waitForMain(root)
    },
    async back() {
      await act(async () => {
        handle.navigate?.(-1)
      })
      await waitForMain(root)
    },
    location: () => handle.location,
    unmount: () => {
      view.unmount()
      queryClient.clear()
    },
  }
  open?.tabs.push(tab)
  return tab
}

async function waitForMain(root: HTMLElement): Promise<void> {
  await waitFor(
    () => {
      expect(root.querySelector('main')?.childElementCount ?? 0).toBeGreaterThan(0)
      expect(within(root).queryByLabelText('Loading')).toBeNull()
    },
    { timeout: 15_000 },
  )
}

/** Installs the gallery daemon with `options`, lets `prepare` seed it, then opens the app at `path`. */
export async function openGalleryApp(
  path: string,
  options: GalleryDaemonOptions = {},
  prepare: (daemon: GalleryDaemon) => void = () => {},
  wrap?: (app: ReactNode) => ReactNode,
): Promise<GalleryApp> {
  const daemon = installGalleryDaemon(options)
  prepare(daemon)
  const savedLinks: GalleryApp['savedLinks'] = []
  open = { daemon, tabs: [], restore: [installLayout(), installObjectUrls(), installLinkCapture(savedLinks)] }
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
  const tab = await openTab(path, wrap)
  await waitFor(() => expect(daemon.requests.some((r) => r.path === '/api/v1/events')).toBe(true), { timeout: 15_000 })
  return { daemon, tab, savedLinks }
}

/** Unmounts every tab, uninstalls the daemon and the layout; call in `afterEach`. */
export function closeGalleryApp(): void {
  for (const tab of open?.tabs ?? []) tab.unmount()
  for (const restore of open?.restore ?? []) restore()
  open?.daemon.uninstall()
  open = null
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  for (const marker of document.querySelectorAll('[data-page-marker]')) marker.remove()
}

/** The element with test ID `id` inside `root`, waiting for it; failing that, one the tab put in a portal on the
 *  document body (a dialog, a menu, an overlay). */
export function findIn(root: HTMLElement, id: string, timeout = 10_000): Promise<HTMLElement> {
  const selector = `[data-testid="${id}"]`
  return waitFor(
    () => {
      const found = root.querySelector<HTMLElement>(selector) ?? document.body.querySelector<HTMLElement>(selector)
      if (!found) throw new Error(`Unable to find an element by: [data-testid="${id}"]`)
      return found
    },
    { timeout },
  )
}

/** The element with test ID `id` anywhere in the document (portals included), or null. */
export function anywhere(id: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
}

/** The media IDs of the grid's tiles in order. */
export function tileIds(root: HTMLElement): string[] {
  const grid = root.querySelector('[data-testid="mggl.grid"]')
  if (!grid) return []
  return [...grid.querySelectorAll('[data-testid="mggl.tile"]')].map((tile) => tile.getAttribute('data-media-id') ?? '')
}

/** The tile of item `mediaId`. */
export function tileOf(root: HTMLElement, mediaId: string): HTMLElement {
  const tile = root.querySelector<HTMLElement>(`[data-testid="mggl.tile"][data-media-id="${mediaId}"]`)
  if (!tile) throw new Error(`no tile for ${mediaId}; tiles: ${tileIds(root).join(', ')}`)
  return tile
}

/** Waits until the grid lists exactly `ids`, in order. */
export async function gridShows(root: HTMLElement, ids: string[], timeout = 10_000): Promise<void> {
  await waitFor(() => expect(tileIds(root)).toEqual(ids), { timeout })
}

/** A node that a page load would remove: the checks' page-lifetime marker. */
export function placePageMarker(): HTMLElement {
  const marker = document.createElement('span')
  marker.setAttribute('data-page-marker', 'mggl')
  document.body.appendChild(marker)
  return marker
}

// ── layout ───────────────────────────────────────────────────────────────────

function gridOf(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>('[data-testid="mggl.grid"]')
}

const scrollTops = new WeakMap<Element, number>()

function tilesIn(grid: Element): Element[] {
  return [...grid.querySelectorAll('[data-testid="mggl.tile"]')]
}

function contentHeight(grid: Element): number {
  return Math.ceil(tilesIn(grid).length / GRID_COLUMNS) * ROW_HEIGHT
}

/** The rectangle the layout gives `element`, in viewport coordinates. */
function layoutRect(element: Element): DOMRect {
  if (element.matches('[data-testid="mggl.grid"]')) return new DOMRect(0, 0, VIEWPORT.width, VIEWPORT.height)
  const grid = gridOf(element)
  if (!grid) return new DOMRect(0, 0, 0, 0)
  const scrollTop = scrollTops.get(grid) ?? 0
  const tile = element.closest('[data-testid="mggl.tile"]')
  const width = VIEWPORT.width / GRID_COLUMNS
  if (tile) {
    const index = tilesIn(grid).indexOf(tile)
    return new DOMRect((index % GRID_COLUMNS) * width, Math.floor(index / GRID_COLUMNS) * ROW_HEIGHT - scrollTop, width, ROW_HEIGHT)
  }
  return new DOMRect(0, contentHeight(grid) - scrollTop, VIEWPORT.width, 1)
}

interface Observed {
  observer: FakeIntersectionObserver
  element: Element
  last: boolean | null
}

const observedElements = new Set<Observed>()

class FakeIntersectionObserver {
  readonly root: Element | Document | null
  readonly rootMargin: string
  readonly thresholds: readonly number[] = [0]
  constructor(
    private readonly callback: IntersectionObserverCallback,
    init: IntersectionObserverInit = {},
  ) {
    this.root = init.root ?? null
    this.rootMargin = init.rootMargin ?? '0px'
  }
  observe(element: Element) {
    const entry = { observer: this, element, last: null }
    observedElements.add(entry)
    queueMicrotask(() => evaluate(entry))
  }
  unobserve(element: Element) {
    for (const entry of observedElements) if (entry.observer === this && entry.element === element) observedElements.delete(entry)
  }
  disconnect() {
    for (const entry of observedElements) if (entry.observer === this) observedElements.delete(entry)
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
  report(element: Element, isIntersecting: boolean, rect: DOMRect) {
    const entry = { target: element, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0, boundingClientRect: rect, intersectionRect: rect, rootBounds: null, time: 0 }
    this.callback([entry as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver)
  }
}

/** A margin of the observer's `rootMargin`, in pixels of a viewport `size` tall. */
function marginPixels(margin: string, size: number): { top: number; bottom: number } {
  const parts = margin.trim().split(/\s+/)
  const toPx = (part: string | undefined) => (part?.endsWith('%') ? (Number.parseFloat(part) / 100) * size : Number.parseFloat(part ?? '0') || 0)
  return { top: toPx(parts[0]), bottom: toPx(parts[2] ?? parts[0]) }
}

function evaluate(entry: Observed): void {
  if (!entry.element.isConnected) return
  const rect = layoutRect(entry.element)
  const margin = marginPixels(entry.observer.rootMargin, VIEWPORT.height)
  const top = -margin.top
  const bottom = VIEWPORT.height + margin.bottom
  const inside = rect.bottom > top && rect.top < bottom
  if (inside === entry.last) return
  entry.last = inside
  act(() => entry.observer.report(entry.element, inside, rect))
}

function reevaluate(): void {
  for (const entry of observedElements) evaluate(entry)
}

function installLayout(): () => void {
  const originalRect = Element.prototype.getBoundingClientRect
  const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
  const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
  const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')
  Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
    return gridOf(this) ? layoutRect(this) : originalRect.call(this)
  }
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return this.matches('[data-testid="mggl.grid"]') ? (scrollTops.get(this) ?? 0) : 0
    },
    set(this: Element, value: number) {
      if (this.matches('[data-testid="mggl.grid"]')) scrollTops.set(this, value)
    },
  })
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get(this: Element) {
      return this.matches('[data-testid="mggl.grid"]') ? VIEWPORT.height : 0
    },
  })
  Object.defineProperty(Element.prototype, 'scrollHeight', {
    configurable: true,
    get(this: Element) {
      return this.matches('[data-testid="mggl.grid"]') ? Math.max(contentHeight(this), VIEWPORT.height) : 0
    },
  })
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  return () => {
    Element.prototype.getBoundingClientRect = originalRect
    for (const [name, descriptor] of [['scrollTop', scrollTop], ['clientHeight', clientHeight], ['scrollHeight', scrollHeight]] as const) {
      if (descriptor) Object.defineProperty(Element.prototype, name, descriptor)
    }
    observedElements.clear()
  }
}

/** Scrolls the grid of `root` so its top is at `top` pixels, as a user's scroll does. */
export async function scrollGridTo(root: HTMLElement, top: number): Promise<void> {
  const grid = root.querySelector<HTMLElement>('[data-testid="mggl.grid"]')
  if (!grid) throw new Error('no mggl.grid to scroll')
  await act(async () => {
    const limit = Math.max(0, Math.max(contentHeight(grid), VIEWPORT.height) - VIEWPORT.height)
    scrollTops.set(grid, Math.min(Math.max(0, top), limit))
    grid.dispatchEvent(new Event('scroll'))
    reevaluate()
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
}

/** Scrolls to the end of the grid until no more tiles arrive. */
export async function scrollGridToEnd(root: HTMLElement, settleMs = 300): Promise<void> {
  for (let rounds = 0; rounds < 200; rounds++) {
    const before = tileIds(root).length
    const grid = root.querySelector<HTMLElement>('[data-testid="mggl.grid"]')
    if (!grid) throw new Error('no mggl.grid to scroll')
    await scrollGridTo(root, contentHeight(grid))
    await new Promise((resolve) => setTimeout(resolve, settleMs))
    await act(async () => reevaluate())
    if (tileIds(root).length === before) return
  }
  throw new Error('the grid kept growing')
}

/** The current scroll top of the grid of `root`. */
export function gridScrollTop(root: HTMLElement): number {
  const grid = root.querySelector('[data-testid="mggl.grid"]')
  return grid ? (scrollTops.get(grid) ?? 0) : 0
}

/** Whether a tile lies at least partly in the grid's visible area. */
export function inViewport(element: Element): boolean {
  const rect = layoutRect(element)
  return rect.bottom > 0 && rect.top < VIEWPORT.height
}

// ── object URLs and saved files ──────────────────────────────────────────────

function installObjectUrls(): () => void {
  const created = URL.createObjectURL
  const revoked = URL.revokeObjectURL
  let next = 1
  URL.createObjectURL = vi.fn(() => `blob:mggl-${next++}`)
  URL.revokeObjectURL = vi.fn()
  return () => {
    URL.createObjectURL = created
    URL.revokeObjectURL = revoked
  }
}

/** Records the href and download name of every anchor the page clicks, and keeps jsdom from navigating to it. */
function installLinkCapture(saved: GalleryApp['savedLinks']): () => void {
  const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) {
    saved.push({ href: this.getAttribute('href') ?? '', download: this.getAttribute('download') })
  })
  return () => spy.mockRestore()
}

/** The text the screen shows for test ID `id`, waiting for it. */
export async function textOf(root: HTMLElement, id: string): Promise<string> {
  const element = await findIn(root, id)
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export { screen }
