// The gallery's header (MGGL-C-002, MGGL-C-008.4, MGGL-C-009, MGGL-C-050.6/.7): the title, the storage the media
// uses, the filters and their result count, and Select and Delete for a selection of tiles.
import { browserLocale, formatCount } from '../mgen-strings'
import { cn } from '../../lib/utils'
import { storageFigure } from './gallery-text'
import { GalleryFilters } from './GalleryFilters'
import { useMgglText } from './mggl-strings'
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
  const locale = browserLocale()
  const summary = useStorageSummary(host.linkState, count !== null).data
  const storage = storageFigure(t, { summary, machine: host.machine, hostUnreachable: host.unreachableHost !== null }, locale)
  const button = 'rounded-md border border-border px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-panel-2 disabled:opacity-40'
  return (
    <header className="flex shrink-0 flex-col gap-3 px-4 pb-3 pt-4 md:px-8">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h1 className="text-[18px] font-semibold text-ink">{t('mggl.title')}</h1>
        <p data-testid="mggl.storage" className="text-[12px] text-muted">{storage}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <GalleryFilters filters={filters} onChange={onFilters} />
        <p data-testid="mggl.result_count" className="text-[12px] text-muted">
          {count === null ? null : t('mggl.result_count', { count: formatCount(count, locale) })}
        </p>
        <div className="ml-auto flex items-center gap-2">
          {selected > 0 && (
            <span data-testid="mggl.selection_count" className="text-[12px] text-muted">
              {t('mggl.result_count', { count: formatCount(selected, locale) })}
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
