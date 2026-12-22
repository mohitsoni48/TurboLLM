// A done generation's media inline in the reply (MGCH-C-037): each image at its own aspect ratio, each video with play
// controls and paused, a deleted item's marker in its place; then Details and, for an image, Use as input. Each item is
// wrapped as `chat.message.media` (media-generation/gallery SF-7) so the gallery's open in chat can mark it, and a
// video streams from a view address rather than being read into page memory (gallery SB-20).
import { type ReactNode, useState } from 'react'
import { useIsMarked } from '../gallery/open-in-chat'
import { useViewAddress } from '../gallery/use-gallery-queries'
import type { GenerationMediaItem } from './generation-types'
import { useMgchText } from './mgch-strings'
import { usePanelOpener } from './panel-context'
import { ResultDetails } from './ResultDetails'
import type { PartRef } from './useJobCard'
import { useMediaFileUrl, useMediaRecord } from './useMediaItem'

const MEDIA_CLASS = 'mt-2 max-h-96 max-w-full rounded-lg bg-panel-2 object-contain'

/** The wrapper of one item in a reply: names the item, and marks it when the chat was opened on it from the gallery. */
function ChatMedia({ mediaId, messageId, children }: { mediaId: string; messageId: string; children: ReactNode }) {
  const marked = useIsMarked(messageId, mediaId)
  return (
    <div data-testid="chat.message.media" data-media-id={mediaId}>
      {marked ? <div data-testid="chat.message.media.marked" className="rounded-lg ring-2 ring-accent ring-offset-2 ring-offset-bg">{children}</div> : children}
    </div>
  )
}

function MediaItemView({ item, prompt }: { item: GenerationMediaItem; prompt: string }) {
  const t = useMgchText()
  const record = useMediaRecord(item.id)
  const deleted = record?.deleted === true
  const video = item.type === 'video'
  const fileUrl = useMediaFileUrl(item.id, !deleted && !video)
  const viewUrl = useViewAddress(item.id, !deleted && video)
  const width = record?.width ?? item.width
  const height = record?.height ?? item.height
  const aspect = width && height ? { aspectRatio: `${width} / ${height}` } : undefined
  if (deleted) {
    return (
      <div data-testid="chat.message.media.deleted">
        <p data-testid="mgch.result.deleted" className="mt-2 text-[13px] text-muted">{t('mgen.media.deleted')}</p>
      </div>
    )
  }
  if (video) {
    return (
      // Generated videos are silent or carry no speech to caption; one with sound starts muted and its controls unmute it.
      <video data-testid="mgch.result.video" controls muted preload="metadata" aria-label={t('mgch.result.video_label', { prompt })} src={viewUrl ?? undefined} width={width} height={height} style={aspect} className={MEDIA_CLASS} />
    )
  }
  return <img data-testid="mgch.result.image" data-media-id={item.id} alt={t('mgch.result.image_alt', { prompt })} src={fileUrl ?? undefined} width={width} height={height} style={aspect} className={MEDIA_CLASS} />
}

export function GenerationResult({ items, prompt, part, canUseAsInput }: {
  items: GenerationMediaItem[]
  prompt: string
  part: PartRef
  canUseAsInput: boolean
}) {
  const t = useMgchText()
  const openPanel = usePanelOpener()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const firstImage = items.find((item) => item.type === 'image')
  return (
    <div>
      {items.map((item) => (
        <ChatMedia key={item.id} mediaId={item.id} messageId={part.messageId}>
          <MediaItemView item={item} prompt={prompt} />
        </ChatMedia>
      ))}
      <div className="mt-1.5 flex flex-wrap gap-3 text-[12px]">
        <button type="button" data-testid="mgch.result.details" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)} className="font-medium text-accent hover:underline">
          {t('mgch.result.details')}
        </button>
        {canUseAsInput && firstImage && openPanel && (
          <button type="button" data-testid="mgch.result.use_as_input" onClick={() => openPanel({ prompt, input: { kind: 'media', mediaId: firstImage.id } })} className="font-medium text-accent hover:underline">
            {t('mgch.result.use_as_input')}
          </button>
        )}
      </div>
      {detailsOpen && <ResultDetails part={part} />}
    </div>
  )
}
