// Beside the voice bar while a voice conversation runs with this machine's model that hears and answers aloud: every
// recording goes to it as audio and its reply is spoken (ADR-485 D2). Whisper is then not needed to talk, only to write
// down what was said, so its absence is said here, with the way to set it up (D3), and nothing is blocked.
import { AudioLines } from 'lucide-react'
import { Link } from 'react-router-dom'
import { speaksAndHears } from '../../lib/spoken-reply'
import type { LoadedModel } from '../../lib/types'
import { useVoiceStatus } from '../../lib/voice/voice-queries'

interface PureVoiceNoteProps {
  /** The voice conversation is on. */
  active: boolean
  model: Pick<LoadedModel, 'audio' | 'audioOut'> | null | undefined
  /** The model runs on a linked machine. */
  remote: boolean
}

export function PureVoiceNote({ active, model, remote }: PureVoiceNoteProps) {
  if (!active || !speaksAndHears(model, remote)) return null
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-[13px] font-medium"
      style={{ borderColor: 'var(--instruction-border)', background: 'var(--status-banner-bg)', color: 'var(--accent)' }}
      role="status"
    >
      <AudioLines size={14} className="shrink-0" />
      <span>Audio model: spoken replies</span>
      <SpeechToTextMissing />
    </div>
  )
}

function SpeechToTextMissing() {
  const status = useVoiceStatus()
  if (status.data?.stt.available === true) return null
  return (
    <span className="min-w-0 flex-1 text-[12px] font-normal text-muted">
      <span>What you say is not written down: speech-to-text is not set up</span>{' '}
      <Link to="/settings?section=voice" className="underline underline-offset-2">Open Settings</Link>
    </span>
  )
}
