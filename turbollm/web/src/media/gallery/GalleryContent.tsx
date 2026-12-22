// What the gallery shows under its header (MGGL-C-001.2, MGGL-C-002.4, MGGL-C-004): the grid, the empty state when
// nothing was ever generated, the no-match state with Clear filters, or why the listing could not be read.
import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query'
import type { GalleryPage, GalleryItem } from '@contract/media-gallery'
import { GalleryGrid } from './GalleryGrid'
import { useMgglText } from './mggl-strings'
import type { TileActions } from './TileMenu'
import type { GallerySelection } from './use-gallery-selection'

export interface ContentProps {
  query: UseInfiniteQueryResult<InfiniteData<GalleryPage, unknown>>
  items: GalleryItem[]
  /** A filter other than All is chosen. */
  filtered: boolean
  onClearFilters(): void
  selection: GallerySelection
  unreachableHost: string | null
  actions: TileActions
  onOpen(item: GalleryItem): void
}

export function GalleryContent({ query, items, filtered, onClearFilters, selection, unreachableHost, actions, onOpen }: ContentProps) {
  const t = useMgglText()
  const note = 'px-4 py-10 text-center text-[13px] text-muted md:px-8'
  if (query.isError && items.length === 0) return <p role="alert" className={note}>{query.error.message}</p>
  if (query.isPending) return <div className="flex-1" />
  if (items.length === 0 && !query.hasNextPage) {
    if (!filtered) return <p data-testid="mggl.empty" className={note}>{t('mggl.empty')}</p>
    return (
      <div className={`${note} flex flex-col items-center gap-3`}>
        <p data-testid="mggl.no_match">{t('mggl.no_match')}</p>
        <button type="button" data-testid="mggl.clear_filters" onClick={onClearFilters} className="rounded-md border border-border px-3 py-1.5 text-[13px] font-medium text-ink hover:bg-panel-2">
          {t('mggl.clear_filters')}
        </button>
      </div>
    )
  }
  return (
    <GalleryGrid
      items={items}
      selected={selection.ids}
      unreachableHost={unreachableHost}
      actions={actions}
      paging={query}
      label={t('mggl.title')}
      onTileClick={(item, event) => selection.click(item, event) || onOpen(item)}
      onTileKey={(item, key) => {
        if (key === 'open') onOpen(item)
        else if (key === 'toggle') selection.space(item)
        else actions.askDelete(item)
      }}
    />
  )
}
