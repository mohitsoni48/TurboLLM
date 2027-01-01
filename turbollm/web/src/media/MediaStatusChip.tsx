// The media generation status chip in the app header (MGEN-C-080.3-.5, .8, .10, MGEN-C-084.3-.5): shown while the queue
// phase is not idle or the GPU is held for media generation, on every shell screen. It opens the status panel. Only
// its appearing and disappearing are announced, once each, politely; a percent change is not.
import { useCallback, useRef, useState } from 'react'
import { MediaStatusPanel } from './MediaStatusPanel'
import { useMediaStatusText } from './mgen-status-text'
import { useMgenText } from './mgen-strings'

export function MediaStatusChip() {
  const { chip, details } = useMediaStatusText()
  const [open, setOpen] = useState(false)
  const chipRef = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    chipRef.current?.focus()
  }, [])

  return (
    <div className="flex items-center justify-end px-3">
      <ChipAnnouncer shown={chip !== null} name={chip?.name ?? ''} />
      {chip && (
        <button
          ref={chipRef}
          type="button"
          data-testid="mgen.status.chip"
          aria-label={chip.name}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          className="mt-1 flex items-center gap-2 rounded-full border border-border bg-panel px-3 py-1 text-[12px] text-ink hover:border-accent"
        >
          <span data-testid="mgen.status.chip.stage">{chip.stage}</span>
          {chip.percent && <span data-testid="mgen.status.chip.percent" className="font-mono text-muted">{chip.percent}</span>}
          {chip.queueLength && <span data-testid="mgen.status.chip.queue_length" className="text-muted">{chip.queueLength}</span>}
        </button>
      )}
      {open && details && <MediaStatusPanel details={details} onClose={close} />}
    </div>
  )
}

/** A polite live region that speaks when the chip appears (its name then) and when it goes (MGEN-C-084.4). */
function ChipAnnouncer({ shown, name }: { shown: boolean; name: string }) {
  const t = useMgenText()
  const [wasShown, setWasShown] = useState(shown)
  const [announcement, setAnnouncement] = useState('')
  if (shown !== wasShown) {
    setWasShown(shown)
    setAnnouncement(shown ? name : t('mgen.status.idle'))
  }
  return (
    <div aria-live="polite" className="sr-only">
      {announcement}
    </div>
  )
}
