// A tile's menu (MGGL-C-020.1, MGGL-C-007.2, MGGL-C-065.3 to .5): download, open in chat for an item that has a chat,
// and delete. Its button sits in the tile's caption, follows the grid's tab stop (Tab from a focused tile reaches it)
// and is named "More actions for" the tile's name (owner decision MGGL-R26-SF-2), so the blurred tile's hidden name
// is used for a blurred item.
import { MoreHorizontal } from 'lucide-react'
import type { GalleryItem } from '@contract/media-gallery'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { useMgglText } from './mggl-strings'

export interface TileActions {
  download(item: GalleryItem): void
  openInChat(item: GalleryItem): void
  askDelete(item: GalleryItem): void
}

export interface TileMenuProps {
  item: GalleryItem
  /** The tile's accessible name, which the button's name repeats. */
  name: string
  /** The grid's roving tab stop is on this tile. */
  isTabStop: boolean
  actions: TileActions
}

export function TileMenu({ item, name, isTabStop, actions }: TileMenuProps) {
  const t = useMgglText()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="mggl.tile.menu"
          tabIndex={isTabStop ? 0 : -1}
          aria-label={t('mggl.tile.menu_label', { title: name })}
          onClick={(event) => event.stopPropagation()}
          className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink hover:bg-panel-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <MoreHorizontal size={16} strokeWidth={3} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-testid="mggl.tile.menu.list" align="end" className="min-w-[160px]">
        <DropdownMenuItem data-testid="mggl.tile.menu.download" className="text-[13px]" onSelect={() => actions.download(item)}>
          {t('mggl.action.download')}
        </DropdownMenuItem>
        {item.chat && (
          <DropdownMenuItem data-testid="mggl.tile.menu.open_in_chat" className="text-[13px]" onSelect={() => actions.openInChat(item)}>
            {t('mggl.action.open_in_chat')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem data-testid="mggl.tile.menu.delete" className="text-[13px]" onSelect={() => actions.askDelete(item)}>
          {t('mggl.action.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
