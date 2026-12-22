// The item in full (MGGL-C-006.2, MGGL-C-050.4, SF-4): shown or played from a view address, so a video's range
// requests reach the daemon and the page never holds the file; a video stays paused until played and has play, pause,
// seek and volume. While a forwarding device cannot reach its media host it says so instead. The item sits in
// media-generation/nsfw-blur's blur wrapper: blurred, a video has no controls at all (MGNB-C-004.1).
import { Pause, Play } from 'lucide-react'
import { useRef } from 'react'
import type { GalleryMediaRecord } from '@contract/media-gallery'
import { kindOf } from './gallery-list'
import { textWithoutMissing } from './gallery-text'
import { useMgglText } from './mggl-strings'
import { useViewAddress } from './use-gallery-queries'
import { BlurredMedia } from '../nsfw/BlurredMedia'

const MEDIA_CLASS = 'max-h-[60vh] w-full rounded-lg bg-black object-contain'

export function ViewerMedia({ item, unreachableHost }: { item: GalleryMediaRecord; unreachableHost: string | null }) {
  const t = useMgglText()
  const url = useViewAddress(item.id, unreachableHost === null)
  if (unreachableHost !== null) {
    return (
      <p data-testid="mggl.viewer.unreachable" className="grid min-h-40 place-items-center rounded-lg bg-panel-2 px-4 text-center text-[13px] text-muted">
        {t('mgen.media.host_unreachable', { machine: unreachableHost })}
      </p>
    )
  }
  const media = kindOf(item)
  return (
    <BlurredMedia surface="viewer" mediaId={item.id} jobId={item.job_id} verdict={item.nsfw_verdict ?? 'pending'} media={media} className="rounded-lg">
      {({ blurred, withheld }) => {
        const shown = withheld ? null : url
        if (media === 'video') return <ViewerVideo item={item} url={shown} blurred={blurred} />
        return <img data-testid="mggl.viewer.media" src={shown ?? undefined} alt={blurred ? '' : textWithoutMissing(t, 'mgch.result.image_alt', { prompt: item.prompt })} className={MEDIA_CLASS} />
      }}
    </BlurredMedia>
  )
}

function ViewerVideo({ item, url, blurred }: { item: GalleryMediaRecord; url: string | null; blurred: boolean }) {
  const t = useMgglText()
  const video = useRef<HTMLVideoElement>(null)
  const control = 'grid h-8 w-8 place-items-center rounded-md text-ink hover:bg-panel-2'
  if (blurred) return <video muted data-testid="mggl.viewer.media" src={url ?? undefined} preload="metadata" className={MEDIA_CLASS} />
  return (
    <div className="flex flex-col gap-2">
      {/* Generated videos are silent or carry no speech to caption, as in the chat's result: one with sound starts muted
          and the volume control unmutes it. */}
      <video
        ref={video}
        muted
        data-testid="mggl.viewer.media"
        src={url ?? undefined}
        controls
        preload="metadata"
        aria-label={textWithoutMissing(t, 'mgch.result.video_label', { prompt: item.prompt })}
        className={MEDIA_CLASS}
      />
      <div className="flex items-center gap-2">
        <button type="button" data-testid="mggl.viewer.play" aria-label={t('mggl.viewer.play')} className={control} onClick={() => void video.current?.play()}>
          <Play size={15} aria-hidden />
        </button>
        <button type="button" data-testid="mggl.viewer.pause" aria-label={t('mggl.viewer.pause')} className={control} onClick={() => video.current?.pause()}>
          <Pause size={15} aria-hidden />
        </button>
        <input
          type="range"
          data-testid="mggl.viewer.seek"
          aria-label={t('mggl.viewer.seek')}
          min={0}
          max={item.duration_s ?? 0}
          step={0.1}
          defaultValue={0}
          className="min-w-0 flex-1"
          onChange={(event) => {
            if (video.current) video.current.currentTime = Number(event.target.value)
          }}
        />
        <input
          type="range"
          data-testid="mggl.viewer.volume"
          aria-label={t('mggl.viewer.volume')}
          min={0}
          max={1}
          step={0.05}
          defaultValue={1}
          className="w-24"
          onChange={(event) => {
            if (!video.current) return
            video.current.muted = false
            video.current.volume = Number(event.target.value)
          }}
        />
      </div>
    </div>
  )
}
