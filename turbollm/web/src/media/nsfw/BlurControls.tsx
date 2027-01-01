// The overlay over a blurred item and its one control (MGNB-C-003, MGNB-C-006, MGNB-C-013.2): the label and Show
// centred over the pixels while blurred, Hide again in the corner while revealed. Show and Hide again are one button,
// so focus stays on it when it is pressed. A press never reaches the surface around it (a tile opens its viewer on a
// click).
import type { MouseEvent } from 'react'
import { useMgnbText } from './mgnb-strings'
import type { BlurState } from './use-blur'

export function stopping(run: () => void): (event: MouseEvent) => void {
  return (event) => {
    event.stopPropagation()
    event.preventDefault()
    run()
  }
}

export function BlurControls({ blur, label }: { blur: BlurState; label: string | null }) {
  const t = useMgnbText()
  const { blurred, offers } = blur.decision
  if (offers.length === 0) return null
  const action = blurred ? 'mgnb.action.reveal' : 'mgnb.action.hide'
  return (
    <div className={blurred ? 'absolute inset-0 flex flex-col items-center justify-center gap-2 p-2 text-center' : 'absolute right-1.5 top-1.5'}>
      {blurred && (
        <p data-testid="mgnb.overlay.label" className="rounded bg-black/60 px-2 py-0.5 text-[12px] font-medium text-white">
          {label}
        </p>
      )}
      <button
        type="button"
        data-testid={action}
        onClick={stopping(blurred ? blur.reveal : blur.hide)}
        onKeyDown={(event) => event.stopPropagation()}
        className="rounded-md bg-black/60 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-black/75 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
      >
        {t(action)}
      </button>
    </div>
  )
}
