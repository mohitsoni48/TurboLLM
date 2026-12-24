// The chat filter (MGGL-C-002.2, MGGL-C-064): the app's own styled select on the menu primitive the tile menu uses, so
// its open list is themed like every other menu. The closed control shares the type control's look and is named
// "Chat" with its value; a long title ends in an ellipsis there and shows whole in the list.
import { ChevronDown } from 'lucide-react'
import { useId } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import type { ChatOption } from '../../lib/mggl-api'
import { cn } from '../../lib/utils'
import { useMgglText } from './mggl-strings'

/** The look the chat filter shares with the type control (MGGL-C-064.1, .2). */
export const FILTER_CONTROL = 'h-7 appearance-none rounded-md border border-border bg-bg text-[12px] text-ink'

const ALL_CHATS = ''

export function ChatFilterSelect({ chat, chats, onChange }: { chat: string | null; chats: ChatOption[]; onChange(chat: string | null): void }) {
  const t = useMgglText()
  const labelId = useId()
  const valueId = useId()
  const value = chats.find((option) => option.id === chat)?.title ?? t('mggl.filter.chat_all')
  return (
    <DropdownMenu>
      <span id={labelId} className="sr-only">
        {t('mggl.filter.chat')}
      </span>
      <DropdownMenuTrigger asChild>
        <button type="button" data-testid="mggl.filter.chat" aria-labelledby={`${labelId} ${valueId}`} className={cn(FILTER_CONTROL, 'inline-flex min-w-0 max-w-56 items-center gap-1 px-2')}>
          <span id={valueId} className="min-w-0 truncate">
            {value}
          </span>
          <ChevronDown size={13} aria-hidden className="shrink-0 text-muted" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-testid="mggl.filter.chat.list" align="start" className="max-h-80 w-max max-w-[min(20rem,calc(100vw-2rem))] overflow-y-auto">
        <DropdownMenuRadioGroup value={chat ?? ALL_CHATS} onValueChange={(picked) => onChange(picked === ALL_CHATS ? null : picked)}>
          <DropdownMenuRadioItem data-testid="mggl.filter.chat.all" value={ALL_CHATS} className="text-[13px]">
            {t('mggl.filter.chat_all')}
          </DropdownMenuRadioItem>
          {chats.map((option) => (
            <DropdownMenuRadioItem key={option.id} data-testid="mggl.filter.chat.option" value={option.id} className="text-[13px]">
              <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{option.title}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
