// A done generation's media inline in the reply (MGCH-C-037): each image at its own aspect ratio, each video with play
// controls and paused, a deleted item's marker in its place; then Details and, for an image, Use as input.
import { useState } from 'react'
import type { GenerationMediaItem } from './generation-types'
import { useMgchText } from './mgch-strings'
import { usePanelOpener } from './panel-context'
import { ResultDetails } from './ResultDetails'
import type { PartRef } from './useJobCard'
import { useMediaFileUrl, useMediaRecord } from './useMediaItem'

const MEDIA_CLASS = 'mt-2 max-h-96 max-w-full rounded-lg bg-panel-2 object-contain'

function MediaItemView({ item, prompt }: { item: GenerationMediaItem; prompt: string }) {
  const t = useMgchText()
  const record = useMediaRecord(item.id)
  const deleted = record?.deleted === true
  const url = useMediaFileUrl(item.id, !deleted)
  const width = record?.width ?? item.width
  const height = record?.height ?? item.height
  const aspect = width && height ? { aspectRatio: `${width} / ${height}` } : undefined
  if (deleted) {
    return <p data-testid="mgch.result.deleted" className="mt-2 text-[13px] text-muted">{t('mgen.media.deleted')}</p>
  }
  if (item.type === 'video') {
    return (
      // Generated videos are silent or carry no speech to caption; one with sound starts muted and its controls unmute it.
      <video data-testid="mgch.result.video" controls muted preload="metadata" aria-label={t('mgch.result.video_label', { prompt })} src={url ?? undefined} width={width} height={height} style={aspect} className={MEDIA_CLASS} />
    )
  }
  return <img data-testid="mgch.result.image" data-media-id={item.id} alt={t('mgch.result.image_alt', { prompt })} src={url ?? undefined} width={width} height={height} style={aspect} className={MEDIA_CLASS} />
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
      {items.map((item) => <MediaItemView key={item.id} item={item} prompt={prompt} />)}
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
