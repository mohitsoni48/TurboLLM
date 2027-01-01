// One tile of the grid (MGGL-C-001, MGGL-C-003.3, MGGL-C-004.4, MGGL-C-050.2, MGGL-C-060.1, MGGL-C-065): a square
// picture area holding the whole thumbnail (never the file, never a playing video), and a caption strip below it with
// the type mark, a video's duration, the origin label or the item's chat and the menu button, named for a screen
// reader by type, mode, prompt and date. Its menu offers what the viewer offers. The
// thumbnail sits in media-generation/nsfw-blur's blur wrapper; while it is blurred the tile is named by the hidden name,
// not by its prompt (SF-7).
import { Check, Film, Image as ImageIcon } from 'lucide-react'
import { type KeyboardEvent, type MouseEvent, type ReactNode, useRef } from 'react'
import type { GalleryItem } from '@contract/media-gallery'
import { cn } from '../../lib/utils'
import { browserLocale, type MgenText } from '../mgen-strings'
import { kindOf } from './gallery-list'
import { durationText, originText, tileLabel, typeWord } from './gallery-text'
import { useMgglCountText, useMgglText } from './mggl-strings'
import { useInWindow } from './thumbnail-window'
import { type TileActions, TileMenu } from './TileMenu'
import { type ThumbnailState, useThumbnail } from './useThumbnail'
import { BlurredMedia } from '../nsfw/BlurredMedia'
import { hiddenName, useMgnbText } from '../nsfw/mgnb-strings'
import { useBlur } from '../nsfw/use-blur'

export interface TileProps {
  item: GalleryItem
  /** The tile's place in the grid, for the thumbnail window. */
  index: number
  selected: boolean
  /** The roving tab stop of the grid. */
  isTabStop: boolean
  /** The media host's name while a forwarding device cannot reach it, else null. */
  unreachableHost: string | null
  actions: TileActions
  onActivate(item: GalleryItem, event: MouseEvent<HTMLElement>): void
  onKey(item: GalleryItem, event: KeyboardEvent<HTMLElement>): void
  onFocused(item: GalleryItem): void
}

/** Whether an event happened on the tile itself, not in its menu (whose portal content React bubbles through it). */
function onTile(event: { currentTarget: HTMLElement; target: EventTarget }): boolean {
  return event.target instanceof Node && event.currentTarget.contains(event.target)
}

export function GalleryTile({ item, index, selected, isTabStop, unreachableHost, actions, onActivate, onKey, onFocused }: TileProps) {
  const t = useMgglText()
  const ref = useRef<HTMLLIElement>(null)
  const thumbnail = useThumbnail(item.id, useInWindow(ref, index), unreachableHost !== null)
  const blurTarget = { surface: 'tile' as const, mediaId: item.id, jobId: item.job_id, verdict: item.nsfw_verdict ?? 'pending', media: kindOf(item) }
  const label = useTileLabel(item, blurTarget)
  return (
    <li
      ref={ref}
      data-testid="mggl.tile"
      data-media-id={item.id}
      tabIndex={isTabStop ? 0 : -1}
      aria-label={label}
      onClick={(event) => onTile(event) && onActivate(item, event)}
      onKeyDown={(event) => event.target === event.currentTarget && onKey(item, event)}
      onFocus={(event) => event.target === event.currentTarget && onFocused(item)}
      className={cn(
        'flex cursor-pointer list-none flex-col overflow-hidden rounded-lg border bg-panel outline-none focus-visible:ring-2 focus-visible:ring-accent',
        selected ? 'border-accent' : 'border-border',
      )}
    >
      <div data-testid="mggl.tile.picture" className="relative aspect-square w-full bg-panel">
        <BlurredMedia {...blurTarget} className="absolute inset-0">
          {({ withheld }) => <TileThumbnail thumbnail={withheld ? { kind: 'none' } : thumbnail} unreachableHost={unreachableHost} t={t} />}
        </BlurredMedia>
        {selected && (
          <span data-testid="mggl.tile.selected" className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-accent text-[color:var(--on-accent)]">
            <Check size={13} aria-hidden />
          </span>
        )}
      </div>
      <TileCaption item={item} t={t}>
        <TileMenu item={item} name={label} isTabStop={isTabStop} actions={actions} />
      </TileCaption>
    </li>
  )
}

/** The tile's name: the hidden name while its thumbnail is blurred, else its type, mode, prompt and date. */
function useTileLabel(item: GalleryItem, target: Parameters<typeof useBlur>[0]): string {
  const t = useMgglText()
  const count = useMgglCountText()
  const mgnbText = useMgnbText()
  const { blurred, overlay } = useBlur(target).decision
  return blurred && overlay ? hiddenName(mgnbText, target.media, overlay) : tileLabel(t, count, item, browserLocale())
}

/** The whole thumbnail, drawn inside the square picture area by contain (MGGL-C-065.2). */
function TileThumbnail({ thumbnail, unreachableHost, t }: { thumbnail: ThumbnailState; unreachableHost: string | null; t: MgenText }) {
  if (thumbnail.kind === 'shown') return <img data-testid="mggl.tile.thumb" src={thumbnail.url} alt="" className="h-full w-full object-contain" />
  if (thumbnail.kind === 'none') return null
  const text = thumbnail.kind === 'unreachable' && unreachableHost !== null ? t('mgen.media.host_unreachable', { machine: unreachableHost }) : t('mggl.thumb_unavailable')
  return (
    <p data-testid="mggl.tile.unavailable" className="absolute inset-0 grid place-items-center px-2 text-center text-[12px] text-muted">
      {text}
    </p>
  )
}

/** The strip below the picture (MGGL-C-065.3, .4): the type mark, a video's duration, the origin or chat, and the
 *  menu button, on the panel colour so they stay readable whatever the picture holds. */
function TileCaption({ item, t, children }: { item: GalleryItem; t: MgenText; children: ReactNode }) {
  const count = useMgglCountText()
  const video = kindOf(item) === 'video'
  const origin = originText(t, item)
  const Mark = video ? Film : ImageIcon
  return (
    <div data-testid="mggl.tile.caption" className="flex min-w-0 items-center gap-1.5 bg-panel px-2 py-1 text-[11px] text-muted">
      <span data-testid="mggl.tile.type_mark" title={typeWord(t, item)} className="inline-flex shrink-0">
        <Mark size={13} aria-hidden />
      </span>
      {video && item.duration_s !== null && (
        <span data-testid="mggl.tile.duration" className="shrink-0">
          {durationText(count, item.duration_s)}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        {origin !== null && <span data-testid="mggl.tile.origin" className="truncate">{origin}</span>}
        {item.chat && <span data-testid="mggl.tile.chat" className="truncate">{item.chat.title}</span>}
      </span>
      {children}
    </div>
  )
}
