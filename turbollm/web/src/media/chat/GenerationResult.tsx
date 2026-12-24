// A done generation's media inline in the reply (MGCH-C-037, MGCH-C-093): each item in a frame of its own aspect ratio
// within the column and the height bound, each video with play controls and paused, a deleted item's marker in its
// place; then Details and, for an image, Use as input. Each item is wrapped as `chat.message.media` (media-generation/gallery SF-7) so the gallery's open in chat can mark it, and a
// video streams from a view address rather than being read into page memory (gallery SB-20). Each item's pixels sit in
// media-generation/nsfw-blur's blur wrapper.
import { type CSSProperties, type ReactNode, useState } from 'react'
import { useIsMarked } from '../gallery/open-in-chat'
import { useViewAddress } from '../gallery/use-gallery-queries'
import { BlurredMedia } from '../nsfw/BlurredMedia'
import type { GenerationMediaItem } from './generation-types'
import { useMgchText } from './mgch-strings'
import { usePanelOpener } from './panel-context'
import { ResultDetails } from './ResultDetails'
import { MGCH_CARD_INSET_PX, MGCH_RESULT_MAX_HEIGHT_PX, resultFrame } from './result-frame'
import type { PartRef } from './useJobCard'
import { useMediaFileUrl, useMediaRecord } from './useMediaItem'

/** The media fills its frame, which has the media's own ratio, so nothing is drawn around it (MGCH-C-093). */
const MEDIA_CLASS = 'block h-full w-full'
/** An item whose size is not known yet is shown at its natural size within the column and the height bound. */
const UNSIZED_MEDIA_CLASS = 'block max-w-full'
/** The frame is the media's box: as large as the item is shown. */
const FRAME_CLASS = 'mt-2 overflow-hidden rounded-lg'

/** The wrapper of one item in a reply: names the item, and marks it when the chat was opened on it from the gallery. */
function ChatMedia({ mediaId, messageId, children }: { mediaId: string; messageId: string; children: ReactNode }) {
  const marked = useIsMarked(messageId, mediaId)
  return (
    <div data-testid="chat.message.media" data-media-id={mediaId}>
      {marked ? <div data-testid="chat.message.media.marked" className="rounded-lg ring-2 ring-accent ring-offset-2 ring-offset-bg">{children}</div> : children}
    </div>
  )
}

function MediaItemView({ item, prompt, jobId }: { item: GenerationMediaItem; prompt: string; jobId: string | null }) {
  const t = useMgchText()
  const record = useMediaRecord(item.id)
  const deleted = record?.deleted === true
  const video = item.type === 'video'
  const fileUrl = useMediaFileUrl(item.id, !deleted && !video)
  const viewUrl = useViewAddress(item.id, !deleted && video)
  const width = record?.width ?? item.width
  const height = record?.height ?? item.height
  const sized = width && height ? { width, height } : null
  if (deleted) {
    return (
      <div data-testid="chat.message.media.deleted">
        <p data-testid="mgch.result.deleted" className="mt-2 text-[13px] text-muted">{t('mgen.media.deleted')}</p>
      </div>
    )
  }
  // A record from a daemon before media-generation/nsfw-blur has no verdict: pending, so it is never shown unblurred
  // where blur is on.
  const verdict = record ? (record.nsfw_verdict ?? 'pending') : undefined
  const videoLabel = t('mgch.result.video_label', { prompt })
  const shown = sized ? { width: sized.width, height: sized.height, className: MEDIA_CLASS } : { className: UNSIZED_MEDIA_CLASS, style: { maxHeight: MGCH_RESULT_MAX_HEIGHT_PX } }
  return (
    <div data-testid="mgch.result.frame" className={FRAME_CLASS} style={frameStyle(sized)}>
      <BlurredMedia surface="card" mediaId={item.id} jobId={record?.job_id ?? jobId} verdict={verdict} media={item.type} playControl={videoLabel} className={sized ? 'h-full w-full' : 'inline-block max-w-full align-top'}>
        {({ blurred, withheld }) =>
          video ? (
            // Generated videos are silent or carry no speech to caption; one with sound starts muted and its controls
            // unmute it. Blurred, it has no controls and is never played (MGNB-C-004).
            <video
              data-testid="mgch.result.video"
              controls={!(blurred || withheld)}
              muted
              preload="metadata"
              aria-label={blurred ? undefined : videoLabel}
              src={unlessWithheld(withheld, viewUrl)}
              {...shown}
            />
          ) : (
            <img data-testid="mgch.result.image" data-media-id={item.id} alt={blurred ? '' : t('mgch.result.image_alt', { prompt })} src={unlessWithheld(withheld, fileUrl)} {...shown} />
          )
        }
      </BlurredMedia>
    </div>
  )
}

/** The frame of a sized item: the media's ratio, as wide as the height bound allows and no wider than the chat column.
 *  The column is the card's outer width, so a frame wider than the card's content box reaches out over the card's
 *  padding and border, evenly on both sides, up to edge to edge (MGCH-C-093.1, MGCH-C-093.3). */
function frameStyle(sized: { width: number; height: number } | null): CSSProperties | undefined {
  if (!sized) return undefined
  const frame = resultFrame(sized, MGCH_RESULT_MAX_HEIGHT_PX)
  const bleed = `clamp(-${MGCH_CARD_INSET_PX}px, calc((100% - ${frame.width}px) / 2), 0px)`
  return {
    width: `min(calc(100% + ${2 * MGCH_CARD_INSET_PX}px), ${frame.width}px)`,
    aspectRatio: `${sized.width} / ${sized.height}`,
    marginLeft: bleed,
    marginRight: bleed,
  }
}

/** The media's address, none while the blur setting is not known yet (MGNB-C-002.5). */
function unlessWithheld(withheld: boolean, url: string | null | undefined): string | undefined {
  return withheld ? undefined : (url ?? undefined)
}

export function GenerationResult({ items, prompt, part, canUseAsInput, jobId = null }: {
  items: GenerationMediaItem[]
  prompt: string
  part: PartRef
  canUseAsInput: boolean
  /** The job that made the items, whose revealed previews reveal them (media-generation/nsfw-blur SF-6). */
  jobId?: string | null
}) {
  const t = useMgchText()
  const openPanel = usePanelOpener()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const firstImage = items.find((item) => item.type === 'image')
  return (
    <div>
      {items.map((item) => (
        <ChatMedia key={item.id} mediaId={item.id} messageId={part.messageId}>
          <MediaItemView item={item} prompt={prompt} jobId={jobId} />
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
