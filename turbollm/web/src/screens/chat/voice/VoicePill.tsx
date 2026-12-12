// The voice overlay collapsed (arch §1.6): a small pill above the composer, where the voice bar sits for dictation,
// so the messages can be read while the conversation goes on. The orb still moves with whoever is speaking.
import { Maximize2, X } from 'lucide-react'
import { Button } from '../../../components/ui/button'
import type { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import { voiceLabelText } from '../../../lib/voice/voice-view'
import { useVoiceStore } from '../../../stores/voice'
import { useVoiceView } from './VoiceOverlay'
import { VoiceOrb } from './VoiceOrb'
import { VoiceStatusAnnouncer } from './VoiceStatusAnnouncer'

export interface VoicePillProps {
  /** Expanded by hand (the choice is already saved). */
  onExpand: () => void
  onEnd: () => void
  level: () => AnalyserNode | null
  envelope: TtsEnvelope
}

export function VoicePill({ onExpand, onEnd, level, envelope }: VoicePillProps) {
  const view = useVoiceView()
  const setCollapsed = useVoiceStore((s) => s.setOverlayCollapsed)
  const expand = (): void => {
    setCollapsed(false)
    onExpand()
  }

  return (
    <div className="flex justify-center border-b border-border px-3 py-1.5">
      <div
        data-testid="voice-pill"
        role="group"
        aria-label="Voice conversation"
        className="flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border bg-panel py-1 pl-1 pr-1 shadow-sm"
      >
        <VoiceOrb size="small" label={view.label} level={level} envelope={envelope} />
        <span className="shrink-0 text-[13px] font-medium text-ink">{voiceLabelText(view.label)}</span>
        {view.notice && <span className="min-w-0 truncate text-[12px] text-muted">{view.notice}</span>}
        <Button variant="ghost" size="iconSm" className="h-7 w-7 rounded-full" aria-label="Expand the voice view" title="Expand" onClick={expand}>
          <Maximize2 size={14} />
        </Button>
        <Button variant="ghost" size="iconSm" className="h-7 w-7 rounded-full" aria-label="End conversation" title="End conversation" onClick={onEnd}>
          <X size={14} />
        </Button>
      </div>
      <VoiceStatusAnnouncer label={view.label} notice={view.notice} />
    </div>
  )
}
