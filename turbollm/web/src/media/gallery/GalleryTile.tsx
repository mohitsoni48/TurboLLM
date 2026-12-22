// One tile of the grid (MGGL-C-001, MGGL-C-003.3, MGGL-C-004.4, MGGL-C-050.2, MGGL-C-060.1): the thumbnail only (never
// the file, never a playing video), the type mark, a video's duration, the origin label and the item's chat, named
// for a screen reader by type, mode, prompt and date. Its menu is a pointer shortcut to what the viewer offers. The
// thumbnail sits in media-generation/nsfw-blur's blur wrapper; while it is blurred the tile is named by the hidden name,
// not by its prompt (SF-7).
import { Check, Film, Image as ImageIcon } from 'lucide-react'
import { type KeyboardEvent, type MouseEvent, useRef } from 'react'
import type { GalleryItem } from '@contract/media-gallery'
import { cn } from '../../lib/utils'
import { browserLocale, type MgenText } from '../mgen-strings'
import { kindOf } from './gallery-list'
import { durationText, originText, tileLabel, typeWord } from './gallery-text'
import { useMgglText } from './mggl-strings'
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
        'relative h-[200px] cursor-pointer list-none overflow-hidden rounded-lg border bg-panel-2 outline-none focus-visible:ring-2 focus-visible:ring-accent',
        selected ? 'border-accent' : 'border-border',
      )}
    >
      <BlurredMedia {...blurTarget} className="h-full w-full">
        {({ withheld }) => <TileThumbnail thumbnail={withheld ? { kind: 'none' } : thumbnail} unreachableHost={unreachableHost} t={t} />}
      </BlurredMedia>
      <TileMarks item={item} t={t} />
      {selected && (
        <span data-testid="mggl.tile.selected" className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-accent text-[color:var(--on-accent)]">
          <Check size={13} aria-hidden />
        </span>
      )}
      <TileMenu item={item} actions={actions} />
    </li>
  )
}

/** The tile's name: the hidden name while its thumbnail is blurred, else its type, mode, prompt and date. */
function useTileLabel(item: GalleryItem, target: Parameters<typeof useBlur>[0]): string {
  const t = useMgglText()
  const mgnbText = useMgnbText()
  const { blurred, overlay } = useBlur(target).decision
  return blurred && overlay ? hiddenName(mgnbText, target.media, overlay) : tileLabel(t, item, browserLocale())
}

function TileThumbnail({ thumbnail, unreachableHost, t }: { thumbnail: ThumbnailState; unreachableHost: string | null; t: MgenText }) {
  if (thumbnail.kind === 'shown') return <img data-testid="mggl.tile.thumb" src={thumbnail.url} alt="" className="h-full w-full object-cover" />
  if (thumbnail.kind === 'none') return null
  const text = thumbnail.kind === 'unreachable' && unreachableHost !== null ? t('mgen.media.host_unreachable', { machine: unreachableHost }) : t('mggl.thumb_unavailable')
  return (
    <p data-testid="mggl.tile.unavailable" className="absolute inset-0 grid place-items-center px-2 text-center text-[12px] text-muted">
      {text}
    </p>
  )
}

function TileMarks({ item, t }: { item: GalleryItem; t: MgenText }) {
  const video = kindOf(item) === 'video'
  const origin = originText(t, item)
  const Mark = video ? Film : ImageIcon
  return (
    <div className="absolute inset-x-0 bottom-0 flex flex-col gap-0.5 bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-6 text-[11px] text-white">
      <div className="flex items-center gap-1.5">
        <span data-testid="mggl.tile.type_mark" title={typeWord(t, item)} className="inline-flex">
          <Mark size={13} aria-hidden />
        </span>
        {video && item.duration_s !== null && <span data-testid="mggl.tile.duration">{durationText(t, item.duration_s, browserLocale())}</span>}
      </div>
      {origin !== null && <span data-testid="mggl.tile.origin" className="truncate">{origin}</span>}
      {item.chat && <span data-testid="mggl.tile.chat" className="truncate">{item.chat.title}</span>}
    </div>
  )
}
