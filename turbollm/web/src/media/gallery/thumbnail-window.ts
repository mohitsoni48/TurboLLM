// Which tiles lie within `value:mggl.prefetch_screens` screen heights of the grid's visible area (MGGL-C-003.1). The
// grid's rows are regular, so the window is worked out from the grid's scroll position and the first tiles' layout
// rather than by watching every tile: a gallery of thousands of items keeps one scroll listener, and each tile is told
// only when it enters or leaves the window. The grid also reads the last index in the window to fetch the next page.
import { createContext, type RefObject, useContext, useEffect, useState } from 'react'
import { PREFETCH_SCREENS } from './use-gallery-queries'

type OnChange = (inWindow: boolean) => void

interface Watched {
  element: Element
  onChange: OnChange
  inWindow: boolean | null
}

/** The rows' layout: the first row's top relative to the grid's visible area, the distance between rows and the tiles
 *  in a row. */
interface Rows {
  top: number
  pitch: number
  height: number
  perRow: number
}

export class WindowWatcher {
  private root: Element | null = null
  private readonly watched = new Map<number, Watched>()
  private readonly listeners = new Set<() => void>()
  private lastIndex = -1
  private pending = false

  /** Starts working out the window of the grid `root`; returns the function that stops it. */
  attach(root: Element): () => void {
    this.root = root
    const onScroll = () => this.evaluate()
    root.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    this.schedule()
    return () => {
      root.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      this.root = null
    }
  }

  /** Tells `onChange` whenever tile `index` (its `element`) enters or leaves the window; returns the function that
   *  stops it. */
  watch(index: number, element: Element, onChange: OnChange): () => void {
    const entry: Watched = { element, onChange, inWindow: null }
    this.watched.set(index, entry)
    this.schedule()
    return () => {
      if (this.watched.get(index) === entry) this.watched.delete(index)
    }
  }

  /** The last tile index in the window, -1 before the first measure. */
  readonly lastInWindow = (): number => this.lastIndex

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Works the window out once the tiles that registered together are all in. */
  private schedule(): void {
    if (this.pending) return
    this.pending = true
    queueMicrotask(() => {
      this.pending = false
      this.evaluate()
    })
  }

  private rows(): Rows | null {
    const first = this.watched.get(0)?.element
    if (!this.root || !first) return null
    const top = first.getBoundingClientRect()
    let perRow = 1
    while (this.watched.get(perRow)?.element.getBoundingClientRect().top === top.top) perRow++
    const below = this.watched.get(perRow)?.element.getBoundingClientRect().top
    const rootTop = this.root.getBoundingClientRect().top
    return { top: top.top - rootTop, pitch: below === undefined ? top.height : below - top.top, height: top.height, perRow }
  }

  private evaluate(): void {
    const rows = this.rows()
    if (!rows || !this.root) return
    const visible = this.root.clientHeight
    const reach = PREFETCH_SCREENS * visible
    const pitch = Math.max(rows.pitch, 1)
    const firstRow = Math.max(0, Math.floor((-reach - rows.top - rows.height) / pitch) + 1)
    const lastRow = Math.ceil((visible + reach - rows.top) / pitch) - 1
    for (const [index, entry] of this.watched) {
      const row = Math.floor(index / rows.perRow)
      const inWindow = row >= firstRow && row <= lastRow
      if (inWindow === entry.inWindow) continue
      entry.inWindow = inWindow
      entry.onChange(inWindow)
    }
    const lastIndex = (lastRow + 1) * rows.perRow - 1
    if (lastIndex === this.lastIndex) return
    this.lastIndex = lastIndex
    for (const listener of this.listeners) listener()
  }
}

export const WindowWatcherContext = createContext<WindowWatcher | null>(null)

/** Whether tile `index` (the element of `target`) lies within the window of the grid it is in. */
export function useInWindow(target: RefObject<Element | null>, index: number): boolean {
  const watcher = useContext(WindowWatcherContext)
  const [inWindow, setInWindow] = useState(false)
  useEffect(() => {
    const element = target.current
    if (!element || !watcher) return
    return watcher.watch(index, element, setInWindow)
  }, [target, watcher, index])
  return inWindow
}
