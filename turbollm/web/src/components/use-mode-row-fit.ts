// What the mode control's row layout (mode-row-layout.ts) needs from the page: the control's inner width, followed as
// the sidebar resizes, and the width each mode's icon, gap and whole label need, measured while its label is drawn.
// Until the control has a width (before layout, or where nothing is laid out) every label is shown.
import { useLayoutEffect, useState } from 'react'

/** A segment's look: an equal share of its row, icon and label centred with tight padding (MGGL-W-001.7). */
export const SEGMENT_CLASS = 'flex min-w-0 flex-1 basis-0 items-center justify-center gap-1 px-0.5 py-1.5 text-[12px] font-medium'

/** The icon, the gap after it and the padding on both sides of a segment, in CSS pixels (SEGMENT_CLASS). */
const SEGMENT_CHROME_PX = 13 + 4 + 2 * 2

export interface ModeRowFit {
  /** The control has been laid out with a width. */
  measured: boolean
  innerWidth: number
  labelNeeds: Readonly<Record<string, number>>
}

const UNMEASURED: ModeRowFit = { measured: false, innerWidth: 0, labelNeeds: {} }

/** `control` is the mode control's element while it is shown, else null. */
export function useModeRowFit(control: HTMLElement | null): ModeRowFit {
  const [fit, setFit] = useState<ModeRowFit>(UNMEASURED)
  useLayoutEffect(() => {
    if (!control || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setFit((known) => measured(control, known)))
    observer.observe(control)
    return () => observer.disconnect()
  }, [control])
  return fit
}

function measured(control: HTMLElement, known: ModeRowFit): ModeRowFit {
  const innerWidth = control.clientWidth
  return { measured: innerWidth > 0, innerWidth, labelNeeds: { ...known.labelNeeds, ...drawnLabelNeeds(control) } }
}

/** The needs of the labels drawn now; a label shown as an icon only keeps the need measured while it was drawn. */
function drawnLabelNeeds(control: HTMLElement): Record<string, number> {
  const needs: Record<string, number> = {}
  for (const label of control.querySelectorAll<HTMLElement>('[data-mode-label]')) {
    const mode = label.dataset.modeLabel
    if (mode === undefined || label.classList.contains('sr-only') || label.scrollWidth === 0) continue
    needs[mode] = label.scrollWidth + SEGMENT_CHROME_PX
  }
  return needs
}
