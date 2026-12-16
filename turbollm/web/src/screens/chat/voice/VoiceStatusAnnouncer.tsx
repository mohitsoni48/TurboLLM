// What state the voice conversation is in, for a screen reader (ADR-464 accessibility). Visually hidden: the overlay
// shows the same word. A state has to hold for 300 ms before it is said, so a quick run of states (heard, thinking)
// is one announcement and not a stammer; the same words are never said twice in a row, and a notice is said once,
// with the state it arrives in. A notice going away is not news: nothing is said for it.
//
// One region for the whole conversation (VoiceConversationStatus), kept mounted while the overlay and the pill swap:
// a region inserted and then filled is less reliable, and a new one would say the state again (review P4 B-6).
import { useEffect, useRef, useState } from 'react'
import { voiceLabelText, type VoiceLabel } from '../../../lib/voice/voice-view'
import { useVoiceView } from './useVoiceView'

export interface VoiceStatusAnnouncerProps {
  label: VoiceLabel
  notice: string | null
}

const SETTLE_MS = 300

export function VoiceStatusAnnouncer({ label, notice }: VoiceStatusAnnouncerProps) {
  const [announcement, setAnnouncement] = useState('')
  const lastNotice = useRef<string | null>(null)
  const lastLabel = useRef<VoiceLabel | null>(null)

  useEffect(() => {
    const settled = setTimeout(() => {
      const onlyTheNoticeWent = notice === null && label === lastLabel.current
      const newNotice = notice !== null && notice !== lastNotice.current ? notice : null
      lastNotice.current = notice
      lastLabel.current = label
      if (onlyTheNoticeWent) return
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

/** The conversation's one status region, wherever its surface is. */
export function VoiceConversationStatus() {
  const view = useVoiceView()
  return <VoiceStatusAnnouncer label={view.label} notice={view.notice} />
}
