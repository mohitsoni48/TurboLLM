// The item in full (MGGL-C-006.2, MGGL-C-050.4, MGGL-C-067, SF-4): shown or played from a view address, so a video's
// range requests reach the daemon and the page never holds the file; a video stays paused until played and has play,
// pause, seek and volume below its media area, and no native controls drawn over it. The media area
// (`mggl.viewer.media`) takes the item's own shape and is no wider than the item scaled to the height the viewer offers
// (viewer-frame.ts), laid on whole pixels, so the whole item shows with no bar beside or below it. While a forwarding device cannot reach its media host it says so instead. The item sits in
// media-generation/nsfw-blur's blur wrapper: blurred, a video has no controls at all (MGNB-C-004.1).
import { Pause, Play } from 'lucide-react'
import { type CSSProperties, type SyntheticEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { GalleryMediaRecord } from '@contract/media-gallery'
import { kindOf } from './gallery-list'
import { textWithoutMissing } from './gallery-text'
import { useMgglText } from './mggl-strings'
import { useViewAddress } from './use-gallery-queries'
import { type MediaSize, viewerFrame, wholePixelFrame } from './viewer-frame'
import { BlurredMedia } from '../nsfw/BlurredMedia'
import { useBlur } from '../nsfw/use-blur'

/** The share of the window's height the media area may take. */
const MEDIA_HEIGHT_SHARE = 0.6

const MEDIA_CLASS = 'block h-full w-full object-contain'

export function ViewerMedia({ item, unreachableHost }: { item: GalleryMediaRecord; unreachableHost: string | null }) {
  const t = useMgglText()
  const url = useViewAddress(item.id, unreachableHost === null)
  const video = useRef<HTMLVideoElement>(null)
  const media = kindOf(item)
  const target = { surface: 'viewer' as const, mediaId: item.id, jobId: item.job_id, verdict: item.nsfw_verdict ?? 'pending', media }
  const { blurred } = useBlur(target).decision
  const [column, setColumn] = useState<HTMLDivElement | null>(null)
  const [frameStyle, onDecoded] = useFrameStyle(item, useColumnWidth(column))
  const player: VideoPlayer = {
    play: () => void video.current?.play(),
    pause: () => video.current?.pause(),
    seek(seconds) {
      if (video.current) video.current.currentTime = seconds
    },
    setVolume(volume) {
      if (!video.current) return
      video.current.muted = false
      video.current.volume = volume
    },
  }
  if (unreachableHost !== null) {
    return (
      <p data-testid="mggl.viewer.unreachable" className="grid min-h-40 place-items-center rounded-lg bg-panel-2 px-4 text-center text-[13px] text-muted">
        {t('mgen.media.host_unreachable', { machine: unreachableHost })}
      </p>
    )
  }
  return (
    <div ref={setColumn} className="flex flex-col gap-2">
      <div data-testid="mggl.viewer.media" className="relative shrink-0" style={frameStyle}>
        <BlurredMedia {...target} className="absolute inset-0 rounded-lg">
          {({ withheld }) => {
            const shown = withheld ? undefined : (url ?? undefined)
            if (media === 'video') {
              return (
                // Generated videos are silent or carry no speech to caption, as in the chat's result: one with sound
                // starts muted and the volume control unmutes it.
                <video
                  ref={video}
                  muted
                  src={shown}
                  preload="metadata"
                  aria-label={blurred ? undefined : textWithoutMissing(t, 'mgch.result.video_label', { prompt: item.prompt })}
                  onLoadedMetadata={onDecoded}
                  className={MEDIA_CLASS}
                />
              )
            }
            return <img src={shown} alt={blurred ? '' : textWithoutMissing(t, 'mgch.result.image_alt', { prompt: item.prompt })} onLoad={onDecoded} className={MEDIA_CLASS} />
          }}
        </BlurredMedia>
      </div>
      {media === 'video' && !blurred && <VideoControls item={item} player={player} />}
    </div>
  )
}

/** The media area's size: the record's width and height, or the decoded size while the record has none. */
function useFrameStyle(item: GalleryMediaRecord, columnPx: number | null): [CSSProperties, (event: SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => void] {
  const [decoded, setDecoded] = useState<MediaSize | null>(null)
  const maxHeight = MEDIA_HEIGHT_SHARE * useWindowHeight()
  const recorded = item.width !== null && item.height !== null ? { width: item.width, height: item.height } : null
  const size = recorded ?? decoded
  const onDecoded = (event: SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => {
    const element = event.currentTarget
    const width = element instanceof HTMLVideoElement ? element.videoWidth : element.naturalWidth
    const height = element instanceof HTMLVideoElement ? element.videoHeight : element.naturalHeight
    if (width > 0 && height > 0) setDecoded({ width, height })
  }
  if (size === null) return [{ width: '100%', height: `${maxHeight}px` }, onDecoded]
  const frame = viewerFrame(size, maxHeight)
  if (columnPx === null || columnPx <= 0) return [{ width: `min(100%, ${frame.widthCapPx}px)`, aspectRatio: String(frame.aspectRatio), marginInline: 'auto' }, onDecoded]
  const pixels = wholePixelFrame(frame, columnPx)
  return [{ width: `${pixels.widthPx}px`, height: `${pixels.heightPx}px`, marginLeft: `${pixels.leftPx}px` }, onDecoded]
}

/** The width of the viewer's media column, followed as it changes; null until measured. */
function useColumnWidth(column: HTMLElement | null): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useEffect(() => {
    if (!column || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(column.clientWidth))
    observer.observe(column)
    return () => observer.disconnect()
  }, [column])
  return width
}

function subscribeToResize(onChange: () => void): () => void {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

function useWindowHeight(): number {
  return useSyncExternalStore(subscribeToResize, () => window.innerHeight)
}

/** What the video controls do to the video element. */
interface VideoPlayer {
  play(): void
  pause(): void
  seek(seconds: number): void
  /** Unmutes it at `volume` (0 to 1). */
  setVolume(volume: number): void
}

function VideoControls({ item, player }: { item: GalleryMediaRecord; player: VideoPlayer }) {
  const t = useMgglText()
  const control = 'grid h-8 w-8 place-items-center rounded-md text-ink hover:bg-panel-2'
  return (
    <div className="flex items-center gap-2">
      <button type="button" data-testid="mggl.viewer.play" aria-label={t('mggl.viewer.play')} className={control} onClick={player.play}>
        <Play size={15} aria-hidden />
      </button>
      <button type="button" data-testid="mggl.viewer.pause" aria-label={t('mggl.viewer.pause')} className={control} onClick={player.pause}>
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
        onChange={(event) => player.seek(Number(event.target.value))}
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
        onChange={(event) => player.setVolume(Number(event.target.value))}
      />
    </div>
  )
}
