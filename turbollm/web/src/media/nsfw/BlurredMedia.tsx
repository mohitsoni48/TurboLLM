// The blur wrapper every surface puts around an item's pixels (MGNB-C-003 to MGNB-C-006, MGNB-C-013; plan section 2):
// `mgnb.surface.<surface>` naming its item (or a preview's job), its test hook `data-mgnb-blurred`, the pixels blurred
// by value:mgnb.blur.strength of the shorter displayed side with the overlay label and Show centred over them, and Hide
// again once revealed (BlurControls.tsx). While blurred it is one group named by mgnb.a11y.hidden, and the surface
// drops its own alternative text. A video that may play gets a play control on the card; a blurred one has none.
import { Play } from 'lucide-react'
import { type CSSProperties, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../lib/utils'
import { BlurControls, stopping } from './BlurControls'
import { BLUR_STRENGTH, hiddenName, useMgnbText } from './mgnb-strings'
import { type BlurTarget, useBlur } from './use-blur'

export interface BlurView {
  blurred: boolean
  /** Show nothing of the item yet (no source): the setting or its verdict is not known. */
  withheld: boolean
  /** A video may play. */
  plays: boolean
}

export interface BlurredMediaProps extends BlurTarget {
  /** Offers the play control of an unblurred video (the chat result card's). */
  /** The name of the play control a video that may play gets (none when absent). No `mgnb.` key names it, so the
   *  surface passes its own label of the video (SPEC-FEEDBACK). */
  playControl?: string
  className?: string
  children: (view: BlurView) => ReactNode
}

/** The shorter side of the wrapper as laid out, followed as it resizes: the blur radius is a share of it. */
function useShorterSide(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [side, setSide] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      setSide(Math.min(rect.width, rect.height))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, side]
}

/** While blurred the wrapper is one group named by the hidden name (MGNB-C-107); revealed it is no element of its own
 *  for assistive technology, and the media inside names itself. */
function hiddenGroup(name: string | undefined): { role?: 'group'; 'aria-label'?: string } {
  return name === undefined ? {} : { role: 'group', 'aria-label': name }
}

/** The blur while blurred. On its own compositing layer, so the browser draws it the same way wherever the item sits
 *  on the page (painted with the page, Chrome's blur comes out measurably sharper in some layouts). */
function blurStyle(blurred: boolean, side: number): CSSProperties | undefined {
  return blurred ? { filter: `blur(${(BLUR_STRENGTH * side).toFixed(2)}px)`, willChange: 'transform' } : undefined
}

export function BlurredMedia({ playControl, className, children, ...target }: BlurredMediaProps) {
  const t = useMgnbText()
  const blur = useBlur(target)
  const [ref, side] = useShorterSide()
  const { blurred, overlay, plays } = blur.decision
  const name = blurred && overlay ? hiddenName(t, target.media, overlay) : undefined
  return (
    <div
      ref={ref}
      data-testid={`mgnb.surface.${target.surface}`}
      data-media-id={target.surface === 'preview' ? undefined : target.mediaId}
      data-job-id={target.surface === 'preview' ? (target.jobId ?? undefined) : undefined}
      data-mgnb-blurred={String(blurred)}
      {...hiddenGroup(name)}
      className={cn('relative overflow-hidden', className)}
    >
      <div aria-hidden={blurred || undefined} className="h-full w-full" style={blurStyle(blurred, side)}>
        {children({ blurred, withheld: blur.withheld, plays })}
      </div>
      <BlurControls blur={blur} label={overlay ? t(overlay) : null} />
      {playControl !== undefined && plays && target.media === 'video' && <PlayControl wrapper={ref} label={playControl} />}
    </div>
  )
}

function PlayControl({ wrapper, label }: { wrapper: RefObject<HTMLDivElement | null>; label: string }) {
  const play = () => {
    const video = wrapper.current?.querySelector('video')
    video?.play().catch((error: unknown) => console.warn('[mgnb] the video could not be played', error))
  }
  return (
    <button
      type="button"
      data-testid="mgnb.video.play"
      aria-label={label}
      onClick={stopping(play)}
      className="absolute bottom-1.5 left-1.5 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/75"
    >
      <Play size={15} aria-hidden />
    </button>
  )
}
