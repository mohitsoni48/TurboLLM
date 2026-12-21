// The media generation status panel the header chip opens (MGEN-C-080.1, .2, .4, .6, .9, MGEN-C-084.3): a non-modal
// dialog over the current screen. Its close control and Escape close it and give focus back to the chip.
import { X } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import { MediaStatusDetails } from './MediaStatusDetails'
import type { DetailsText } from './mgen-status-text'
import { useMgenText } from './mgen-strings'

export function MediaStatusPanel({ details, onClose }: { details: DetailsText; onClose: () => void }) {
  const t = useMgenText()
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-labelledby={titleId}
      data-testid="mgen.status.panel"
      className="fixed right-3 top-12 z-50 w-80 max-w-[calc(100vw-1.5rem)] rounded-lg border border-border bg-panel p-4 shadow-lg"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id={titleId} className="text-[13px] font-semibold text-ink">
          {t('mgen.status.title')}
        </h2>
        <button
          ref={closeRef}
          type="button"
          data-testid="mgen.status.panel.close"
          aria-label={t('mgen.status.close')}
          onClick={onClose}
          className="rounded p-1 text-muted hover:text-ink"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <MediaStatusDetails details={details} />
    </div>
  )
}
