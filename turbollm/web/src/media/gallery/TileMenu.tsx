// A tile's menu (MGGL-C-020.1, MGGL-C-007.2): download, open in chat for an item that has a chat, and delete. A pointer
// shortcut only: it is out of the tab order and hidden from screen readers, which reach the same actions through the
// viewer that Enter opens (MGGL-C-060.2).
import { MoreHorizontal } from 'lucide-react'
import type { GalleryItem } from '@contract/media-gallery'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { useMgglText } from './mggl-strings'

export interface TileActions {
  download(item: GalleryItem): void
  openInChat(item: GalleryItem): void
  askDelete(item: GalleryItem): void
}

export function TileMenu({ item, actions }: { item: GalleryItem; actions: TileActions }) {
  const t = useMgglText()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="mggl.tile.menu"
          tabIndex={-1}
          aria-hidden
          onClick={(event) => event.stopPropagation()}
          className="absolute left-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-md bg-black/50 text-white hover:bg-black/70"
        >
          <MoreHorizontal size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[160px]">
        <DropdownMenuItem data-testid="mggl.tile.menu.download" className="text-[13px]" onSelect={() => actions.download(item)}>
          {t('mggl.action.download')}
        </DropdownMenuItem>
        {item.chat && (
          <DropdownMenuItem className="text-[13px]" onSelect={() => actions.openInChat(item)}>
            {t('mggl.action.open_in_chat')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className="text-[13px]" onSelect={() => actions.askDelete(item)}>
          {t('mggl.action.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
