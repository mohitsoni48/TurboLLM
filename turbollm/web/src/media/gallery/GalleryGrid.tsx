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

export function GalleryGrid({ items, selected, unreachableHost, actions, paging, label, onTileClick, onTileKey }: GridProps) {
  const gridRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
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
        <ul ref={listRef} aria-label={label} className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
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

/** Reads the next page once the last loaded tile comes within the window (MGGL-C-003.1). */
function useNextPageNearEnd(watcher: WindowWatcher, loaded: number, paging: GridPaging): void {
  const lastInWindow = useSyncExternalStore(watcher.subscribe, watcher.lastInWindow)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = paging
  const nearEnd = loaded > 0 && lastInWindow >= loaded - 1
  useEffect(() => {
    if (nearEnd && hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [nearEnd, hasNextPage, isFetchingNextPage, fetchNextPage])
}
