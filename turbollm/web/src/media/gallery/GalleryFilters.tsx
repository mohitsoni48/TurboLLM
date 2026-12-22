// The type and chat filters (MGGL-C-002): All, Images or Videos, and every chat that has a listed item, most recently
// updated first (SF-15).
import { cn } from '../../lib/utils'
import { useMgglText } from './mggl-strings'
import { useChatOptions } from './use-gallery-queries'
import type { GalleryFilters as Filters, GalleryTypeFilter } from './filter-state'

const TYPES: { type: GalleryTypeFilter; key: string; testId: string }[] = [
  { type: 'all', key: 'mggl.filter.type_all', testId: 'mggl.filter.type.all' },
  { type: 'image', key: 'mggl.filter.type_images', testId: 'mggl.filter.type.images' },
  { type: 'video', key: 'mggl.filter.type_videos', testId: 'mggl.filter.type.videos' },
]

const ALL_CHATS = ''

export function GalleryFilters({ filters, onChange }: { filters: Filters; onChange(filters: Filters): void }) {
  const t = useMgglText()
  const chats = useChatOptions().data ?? []
  return (
    <div className="flex flex-wrap items-center gap-3">
      <fieldset data-testid="mggl.filter.type" className="flex overflow-hidden rounded-md border border-border">
        <legend className="sr-only">{t('mggl.filter.type')}</legend>
        {TYPES.map(({ type, key, testId }) => (
          <button
            key={type}
            type="button"
            data-testid={testId}
            aria-pressed={filters.type === type}
            onClick={() => onChange({ ...filters, type })}
            className={cn('px-2.5 py-1 text-[12px] font-medium', filters.type === type ? 'bg-accent text-[color:var(--on-accent)]' : 'text-muted hover:bg-panel-2')}
          >
            {t(key)}
          </button>
        ))}
      </fieldset>
      <select
        data-testid="mggl.filter.chat"
        aria-label={t('mggl.filter.chat')}
        value={filters.chat ?? ALL_CHATS}
        onChange={(event) => onChange({ ...filters, chat: event.target.value === ALL_CHATS ? null : event.target.value })}
        className="max-w-56 truncate rounded-md border border-border bg-bg px-2 py-1 text-[12px] text-ink"
      >
        <option data-testid="mggl.filter.chat.all" value={ALL_CHATS}>
          {t('mggl.filter.chat_all')}
        </option>
        {chats.map((chat) => (
          <option key={chat.id} data-testid="mggl.filter.chat.option" value={chat.id}>
            {chat.title}
          </option>
        ))}
      </select>
    </div>
  )
}
