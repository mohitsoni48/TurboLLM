// The viewer (MGGL-C-005.5, MGGL-C-006, MGGL-C-007.2, MGGL-C-020, MGGL-C-021.1, MGGL-C-050.3/.4, MGGL-W-001.2): an
// overlay over the grid at `/workspace/media/<id>`, so the grid and its scroll stay under it. It shows the item and
// what made it, downloads through a download address, opens the item's chat, asks to delete it, and moves through the
// filtered list. An item deleted while it is open shows the deleted marker; one already gone when opened, the error.
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useState } from 'react'
import type { GalleryItem, GalleryItemAnswer } from '@contract/media-gallery'
import { Dialog } from '../../components/ui/dialog'
import { requestMediaAddress } from '../../lib/mggl-api'
import { browserLocale } from '../mgen-strings'
import { isDeletedItem } from './gallery-list'
import { tileLabel } from './gallery-text'
import { useMgglCountText, useMgglText } from './mggl-strings'
import { saveFromAddress } from '../../lib/save-from-address'
import { addressRefusalText } from './transfer-address'
import { pageTimeZone, useGalleryItem } from './use-gallery-queries'
import { ViewerDetails } from './ViewerDetails'
import { ViewerMedia } from './ViewerMedia'

export interface ViewerProps {
  mediaId: string
  /** The media host's name while a forwarding device cannot reach it, else null. */
  unreachableHost: string | null
  previous: (() => void) | null
  next: (() => void) | null
  onClose(): void
  onOpenInChat(item: GalleryItem): void
  onAskDelete(item: GalleryItem): void
}

/** Whether the item was already deleted when this viewer first showed it (then the error says so, not the marker). */
function useDeletedAtOpen(mediaId: string, item: GalleryItemAnswer | undefined): boolean {
  const [first, setFirst] = useState<{ mediaId: string; deleted: boolean } | null>(null)
  if (item && first?.mediaId !== mediaId) setFirst({ mediaId, deleted: isDeletedItem(item) })
  return first?.mediaId === mediaId && first.deleted
}

export function GalleryViewer({ mediaId, unreachableHost, previous, next, onClose, onOpenInChat, onAskDelete }: ViewerProps) {
  const t = useMgglText()
  const count = useMgglCountText()
  const item = useGalleryItem(mediaId).data
  const deletedAtOpen = useDeletedAtOpen(mediaId, item)
  const [failure, setFailure] = useState<{ mediaId: string; text: string } | null>(null)
  const download = async (record: GalleryItem) => {
    setFailure(null)
    try {
      saveFromAddress((await requestMediaAddress(record.id, 'download', pageTimeZone())).url)
    } catch (error) {
      setFailure({ mediaId: record.id, text: addressRefusalText(t, error) })
    }
  }
  const error = failure?.mediaId === mediaId ? failure.text : deletedAtOpen ? t('mgen.media.deleted') : null
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <DialogPrimitive.Content
          data-testid="mggl.viewer"
          aria-describedby={undefined}
          className="fixed inset-4 z-50 flex flex-col gap-3 overflow-y-auto rounded-[var(--radius-lg)] border border-border bg-panel p-4 shadow-[var(--shadow-2)] focus:outline-none md:inset-10"
        >
          <DialogPrimitive.Title className="sr-only">{item ? tileLabel(t, count, item, browserLocale()) : t('mggl.title')}</DialogPrimitive.Title>
          <ViewerNavigation previous={previous} next={next} onClose={onClose} />
          {item && <ViewerBody item={item} unreachableHost={unreachableHost} deletedAtOpen={deletedAtOpen} actions={{ download, onOpenInChat, onAskDelete }} />}
          {error !== null && (
            <p data-testid="mggl.viewer.error" role="alert" className="text-[13px] text-[color:var(--err)]">
              {error}
            </p>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </Dialog>
  )
}

function ViewerNavigation({ previous, next, onClose }: Pick<ViewerProps, 'previous' | 'next' | 'onClose'>) {
  const t = useMgglText()
  const control = 'grid h-8 w-8 place-items-center rounded-md text-ink hover:bg-panel-2 disabled:opacity-30'
  return (
    <div className="flex items-center gap-1">
      <button type="button" data-testid="mggl.viewer.previous" aria-label={t('mggl.viewer.previous')} disabled={!previous} onClick={() => previous?.()} className={control}>
        <ChevronLeft size={16} aria-hidden />
      </button>
      <button type="button" data-testid="mggl.viewer.next" aria-label={t('mggl.viewer.next')} disabled={!next} onClick={() => next?.()} className={control}>
        <ChevronRight size={16} aria-hidden />
      </button>
      <button type="button" data-testid="mggl.viewer.close" aria-label={t('mgch.panel.close')} onClick={onClose} className={`ml-auto ${control}`}>
        <X size={16} aria-hidden />
      </button>
    </div>
  )
}

interface BodyActions {
  download(item: GalleryItem): Promise<void>
  onOpenInChat(item: GalleryItem): void
  onAskDelete(item: GalleryItem): void
}

function ViewerBody({ item, unreachableHost, deletedAtOpen, actions }: { item: GalleryItemAnswer; unreachableHost: string | null; deletedAtOpen: boolean; actions: BodyActions }) {
  const t = useMgglText()
  const action = 'rounded-md border border-border px-3 py-1.5 text-[13px] font-medium text-ink hover:bg-panel-2'
  return (
    <>
      {isDeletedItem(item) ? (
        !deletedAtOpen && <p data-testid="mggl.viewer.deleted" className="grid min-h-40 place-items-center rounded-lg bg-panel-2 text-[13px] text-muted">{t('mgen.media.deleted')}</p>
      ) : (
        <ViewerMedia item={item} unreachableHost={unreachableHost} />
      )}
      <ViewerDetails item={item} />
      {!isDeletedItem(item) && (
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="mggl.viewer.download" className={action} onClick={() => void actions.download(item)}>{t('mggl.action.download')}</button>
          {item.chat && <button type="button" data-testid="mggl.viewer.open_in_chat" className={action} onClick={() => actions.onOpenInChat(item)}>{t('mggl.action.open_in_chat')}</button>}
          <button type="button" data-testid="mggl.viewer.delete" className={action} onClick={() => actions.onAskDelete(item)}>{t('mggl.action.delete')}</button>
        </div>
      )}
      <p data-testid="mggl.viewer.metadata_notice" className="text-[12px] text-muted">{t('mggl.metadata_notice')}</p>
    </>
  )
}
