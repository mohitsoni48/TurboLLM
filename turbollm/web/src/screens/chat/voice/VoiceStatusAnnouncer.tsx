// What state the voice conversation is in, for a screen reader (ADR-464 accessibility). Visually hidden: the overlay
// shows the same word. A state has to hold for 300 ms before it is said, so a quick run of states (heard, thinking)
// is one announcement and not a stammer; the same words are never said twice in a row, and a notice is said once,
// with the state it arrives in.
import { useEffect, useRef, useState } from 'react'
import { voiceLabelText, type VoiceLabel } from '../../../lib/voice/voice-view'

export interface VoiceStatusAnnouncerProps {
  label: VoiceLabel
  notice: string | null
}

const SETTLE_MS = 300

export function VoiceStatusAnnouncer({ label, notice }: VoiceStatusAnnouncerProps) {
  const [announcement, setAnnouncement] = useState('')
  const lastNotice = useRef<string | null>(null)

  useEffect(() => {
    const settled = setTimeout(() => {
      const newNotice = notice !== null && notice !== lastNotice.current ? notice : null
      lastNotice.current = notice
      setAnnouncement(newNotice ? `${voiceLabelText(label)}. ${newNotice}` : voiceLabelText(label))
    }, SETTLE_MS)
    return () => clearTimeout(settled)
  }, [label, notice])

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {announcement}
    </div>
  )
}
