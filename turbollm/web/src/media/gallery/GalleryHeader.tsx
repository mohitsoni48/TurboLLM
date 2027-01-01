// The gallery's header (MGGL-C-002, MGGL-C-008.4, MGGL-C-009, MGGL-C-050.6/.7, MGGL-C-063): the title, the storage the
// media use, the filters with their result count while they narrow the list, and Select and Delete for a selection of
// tiles, whose count reads as a selection, not as an item count.
import { browserLocale } from '../mgen-strings'
import { cn } from '../../lib/utils'
import { storageFigure } from './gallery-text'
import { GalleryFilters } from './GalleryFilters'
import { headerCounts } from './header-counts'
import { useMgglCountText, useMgglText } from './mggl-strings'
import { useStorageSummary } from './use-gallery-queries'
import type { MediaHost } from './use-media-host'
import type { GalleryFilters as Filters } from './filter-state'

export interface HeaderProps {
  filters: Filters
  onFilters(filters: Filters): void
  /** The filters' result count, null until read. */
  count: number | null
  host: MediaHost
  selecting: boolean
  selected: number
  onSelect(): void
  onDelete(): void
}

export function GalleryHeader({ filters, onFilters, count, host, selecting, selected, onSelect, onDelete }: HeaderProps) {
  const t = useMgglText()
  const countText = useMgglCountText()
  const summary = useStorageSummary(host.linkState, count !== null).data
  const storage = storageFigure(t, countText, { summary, machine: host.machine, hostUnreachable: host.unreachableHost !== null }, browserLocale())
  const shown = headerCounts({ total: summary?.total.count ?? 0, filters, matching: count ?? 0, selected })
  const button = 'rounded-md border border-border px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-panel-2 disabled:opacity-40'
  return (
    <header className="flex shrink-0 flex-col gap-3 px-4 pb-3 pt-4 md:px-8">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h1 className="text-[18px] font-semibold text-ink">{t('mggl.title')}</h1>
        <p data-testid="mggl.storage" className="text-[12px] text-muted">{storage}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <GalleryFilters filters={filters} onChange={onFilters} />
        {shown.resultCount !== null && count !== null && (
          <p data-testid="mggl.result_count" className="text-[12px] text-muted">
            {countText(shown.resultCount.key, shown.resultCount.count)}
          </p>
        )}
        <div className="ml-auto flex items-center gap-2">
          {shown.selectedCount !== null && (
            <span data-testid="mggl.selection_count" className="text-[12px] text-muted">
              {countText(shown.selectedCount.key, shown.selectedCount.count)}
            </span>
          )}
          <button type="button" data-testid="mggl.select" aria-pressed={selecting} onClick={onSelect} className={cn(button, selecting && 'border-accent')}>
            {t('mggl.action.select')}
          </button>
          <button type="button" data-testid="mggl.delete" disabled={selected === 0} onClick={onDelete} className={button}>
            {t('mggl.action.delete')}
          </button>
        </div>
      </div>
    </header>
  )
}
