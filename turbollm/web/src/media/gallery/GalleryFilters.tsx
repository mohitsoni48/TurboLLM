// The type and chat filters (MGGL-C-002, MGGL-C-064.2): All, Images or Videos, and every chat that has a listed item,
// most recently updated first (SF-15), kept on one line beside each other.
import { cn } from '../../lib/utils'
import { ChatFilterSelect, FILTER_CONTROL } from './ChatFilterSelect'
import { useMgglText } from './mggl-strings'
import { useChatOptions } from './use-gallery-queries'
import type { GalleryFilters as Filters, GalleryTypeFilter } from './filter-state'

const TYPES: { type: GalleryTypeFilter; key: string; testId: string }[] = [
  { type: 'all', key: 'mggl.filter.type_all', testId: 'mggl.filter.type.all' },
  { type: 'image', key: 'mggl.filter.type_images', testId: 'mggl.filter.type.images' },
  { type: 'video', key: 'mggl.filter.type_videos', testId: 'mggl.filter.type.videos' },
]

export function GalleryFilters({ filters, onChange }: { filters: Filters; onChange(filters: Filters): void }) {
  const t = useMgglText()
  const chats = useChatOptions().data ?? []
  return (
    <div className="flex min-w-0 flex-nowrap items-center gap-2">
      <fieldset data-testid="mggl.filter.type" className={cn(FILTER_CONTROL, 'flex shrink-0 overflow-hidden')}>
        <legend className="sr-only">{t('mggl.filter.type')}</legend>
        {TYPES.map(({ type, key, testId }) => (
          <button
            key={type}
            type="button"
            data-testid={testId}
            aria-pressed={filters.type === type}
            onClick={() => onChange({ ...filters, type })}
            className={cn('h-full px-2.5 font-medium', filters.type === type ? 'bg-accent text-[color:var(--on-accent)]' : 'text-muted hover:bg-panel-2')}
          >
            {t(key)}
          </button>
        ))}
      </fieldset>
      <ChatFilterSelect chat={filters.chat} chats={chats} onChange={(chat) => onChange({ ...filters, chat })} />
    </div>
  )
}
