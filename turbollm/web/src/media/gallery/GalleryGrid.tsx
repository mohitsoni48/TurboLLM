// The grid of tiles (MGGL-C-001, MGGL-C-003, MGGL-C-060.1/.2, MGGL-W-004): the scrolling element, every loaded tile
// kept in the document, one tab stop moved by the arrow keys, Enter opening a tile, and the next page read as the end
// of the list comes within the prefetch window.
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { GalleryItem } from '@contract/media-gallery'
import { GalleryTile } from './GalleryTile'
import { WindowWatcher, WindowWatcherContext } from './thumbnail-window'
import type { TileActions } from './TileMenu'

export interface GridPaging {
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  fetchNextPage(): unknown
}

export interface GridProps {
  items: GalleryItem[]
  selected: ReadonlySet<string>
  unreachableHost: string | null
  actions: TileActions
  paging: GridPaging
  label: string
  onTileClick(item: GalleryItem, event: MouseEvent<HTMLElement>): void
  onTileKey(item: GalleryItem, key: 'open' | 'toggle' | 'delete'): void
}

type TileIntent = { move: number } | { action: 'open' | 'toggle' | 'delete' }

const ACTIONS: Record<string, 'open' | 'toggle' | 'delete'> = { Enter: 'open', ' ': 'toggle', Delete: 'delete' }

/** What a key pressed on a tile asks for: a move by tiles (a row is `perRow` tiles), an action, or nothing. */
function intentOf(key: string, perRow: number): TileIntent | null {
  const moves: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: perRow, ArrowUp: -perRow }
  if (moves[key] !== undefined) return { move: moves[key] }
  return ACTIONS[key] ? { action: ACTIONS[key] } : null
}

/** Tiles per row as laid out: those level with the first tile. */
function rowLength(list: HTMLElement): number {
  const tiles = [...list.children]
  const top = tiles[0]?.getBoundingClientRect().top
  const level = tiles.filter((tile) => tile.getBoundingClientRect().top === top).length
  return Math.max(1, level === tiles.length ? 1 : level)
}

/** The narrowest a tile column may be, and the gap between columns and rows, in CSS pixels. A phone-width window
 *  (390) fits two columns, so its first screen and the prefetch window hold several tiles. */
const TILE_MIN_PX = 170
const TILE_GAP_PX = 8

/** As many whole-pixel columns of at least TILE_MIN_PX as fit `width`, so every tile and its picture area sit on
 *  whole pixels and draw their thumbnail edges crisply (MGGL-C-065.1). */
export function tileColumns(width: number): string | undefined {
  if (width <= 0) return undefined
  const count = Math.max(1, Math.floor((width + TILE_GAP_PX) / (TILE_MIN_PX + TILE_GAP_PX)))
  const column = Math.max(1, Math.floor((width - TILE_GAP_PX * (count - 1)) / count))
  return `repeat(${count}, ${column}px)`
}

/** The grid's column template, followed as the list's width changes; undefined until it is measured. */
function useTileColumns(list: HTMLUListElement | null): string | undefined {
  const [columns, setColumns] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setColumns(tileColumns(list.clientWidth)))
    observer.observe(list)
    return () => observer.disconnect()
  }, [list])
  return columns
}

export function GalleryGrid({ items, selected, unreachableHost, actions, paging, label, onTileClick, onTileKey }: GridProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const [list, setList] = useState<HTMLUListElement | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)
  const columns = useTileColumns(list)
  const attachList = (element: HTMLUListElement | null) => {
    listRef.current = element
    setList(element)
  }
  const [watcher] = useState(() => new WindowWatcher())
  const [focusedId, setFocusedId] = useState<string | null>(null)
  useEffect(() => {
    if (!gridRef.current) return
    return watcher.attach(gridRef.current)
  }, [watcher])
  useNextPageNearEnd(watcher, items.length, paging)
  const tabStop = items.some((item) => item.id === focusedId) ? focusedId : (items[0]?.id ?? null)

  const moveFocus = (from: GalleryItem, by: number) => {
    const next = items[items.findIndex((item) => item.id === from.id) + by]
    if (!next) return
    setFocusedId(next.id)
    const tiles = [...(listRef.current?.children ?? [])] as HTMLElement[]
    tiles.find((tile) => tile.dataset.mediaId === next.id)?.focus()
  }
  const onKey = (item: GalleryItem, event: KeyboardEvent<HTMLElement>) => {
    const intent = intentOf(event.key, listRef.current ? rowLength(listRef.current) : 1)
    if (!intent) return
    event.preventDefault()
    if ('move' in intent) moveFocus(item, intent.move)
    else onTileKey(item, intent.action)
  }

  return (
    <WindowWatcherContext.Provider value={watcher}>
      <div ref={gridRef} data-testid="mggl.grid" className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 md:px-8">
        <ul
          ref={attachList}
          aria-label={label}
          className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2"
          style={columns === undefined ? undefined : { gridTemplateColumns: columns }}
        >
          {items.map((item, index) => (
            <GalleryTile
              key={item.id}
              item={item}
              index={index}
              selected={selected.has(item.id)}
              isTabStop={item.id === tabStop}
              unreachableHost={unreachableHost}
              actions={actions}
              onActivate={onTileClick}
              onKey={onKey}
              onFocused={(focused) => setFocusedId(focused.id)}
            />
          ))}
        </ul>
      </div>
    </WindowWatcherContext.Provider>
  )
}

const NEXT_PAGE_RETRY_MS = 5000

/** Reads the next page once the last loaded tile comes within the window (MGGL-C-003.1). */
export function useNextPageNearEnd(watcher: WindowWatcher, loaded: number, paging: GridPaging): void {
  const lastInWindow = useSyncExternalStore(watcher.subscribe, watcher.lastInWindow)
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = paging
  const nearEnd = loaded > 0 && lastInWindow >= loaded - 1
  useEffect(() => {
    if (!nearEnd || !hasNextPage || isFetchingNextPage) return
    // A page that just failed is asked for again after a pause: at once, it would be asked for in a tight loop.
    if (!isFetchNextPageError) return void fetchNextPage()
    const retry = setTimeout(() => void fetchNextPage(), NEXT_PAGE_RETRY_MS)
    return () => clearTimeout(retry)
  }, [nearEnd, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage])
}
