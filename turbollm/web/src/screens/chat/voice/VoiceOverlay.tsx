// The voice conversation's own screen (arch §1.6): a translucent layer over the messages, never over the composer,
// with the orb in the middle, the state under it, the captions, and the few controls a conversation needs. It is the
// activity indicator in voice mode: the streaming bubble's spinner is not shown while it is up (P4-8).
//
// It reads the voice view (lib/voice/voice-view.ts) and nothing else: captions and states change it without the chat
// screen re-rendering. Collapse shrinks it to the pill above the composer and remembers that.
import { useSyncExternalStore } from 'react'
import { Mic, Minimize2, PhoneOff, Square } from 'lucide-react'
import { Button } from '../../../components/ui/button'
import type { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import { voiceLabelText, voiceView, type VoiceLabel, type VoiceView } from '../../../lib/voice/voice-view'
import { useVoiceStore } from '../../../stores/voice'
import { VoiceCaptions } from './VoiceCaptions'
import { VoiceOrb } from './VoiceOrb'
import { VoiceStatusAnnouncer } from './VoiceStatusAnnouncer'

export interface VoiceOverlayProps {
  /** Collapsed by hand (the choice is already saved). */
  onCollapse: () => void
  /** Stop the reply: still being written, or still being read. */
  onStopReply: () => void
  onEnd: () => void
  /** Listen again after the conversation paused. */
  onResume: () => void
  level: () => AnalyserNode | null
  envelope: TtsEnvelope
}

/** The voice view, re-rendering only the component that reads it. */
export function useVoiceView(): VoiceView {
  return useSyncExternalStore(voiceView.subscribe, voiceView.get)
}

const LAYER_STYLE = {
  background: 'color-mix(in srgb, var(--bg) 82%, transparent)',
  backdropFilter: 'blur(6px)',
  WebkitBackdropFilter: 'blur(6px)',
}
const GLOW_STYLE = {
  background: 'radial-gradient(circle at 50% 42%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 62%)',
}

export function VoiceOverlay({ onCollapse, onStopReply, onEnd, onResume, level, envelope }: VoiceOverlayProps) {
  const view = useVoiceView()
  const setCollapsed = useVoiceStore((s) => s.setOverlayCollapsed)
  const collapse = (): void => {
    setCollapsed(true)
    onCollapse()
  }

  return (
    <section aria-label="Voice conversation" className="absolute inset-0 z-20 flex flex-col" style={LAYER_STYLE}>
      <div aria-hidden className="pointer-events-none absolute inset-0" style={GLOW_STYLE} />
      <div className="relative flex justify-end p-2">
        <Button variant="ghost" size="iconSm" aria-label="Collapse the voice view" title="Collapse" onClick={collapse}>
          <Minimize2 size={16} />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-hidden px-4">
        <VoiceOrb size="large" label={view.label} level={level} envelope={envelope} />
        <StateLine label={view.label} notice={view.notice} />
        <VoiceCaptions user={view.userCaption} assistant={view.assistantCaption} />
      </div>
      <Controls view={view} onStopReply={onStopReply} onEnd={onEnd} onResume={onResume} />
      <VoiceStatusAnnouncer label={view.label} notice={view.notice} />
    </section>
  )
}

/** The state word under the orb, with a dot in the colour of whoever has the turn. */
function StateLine({ label, notice }: { label: VoiceLabel; notice: string | null }) {
  return (
    <div className="flex flex-col items-center gap-1 text-center">
      <span data-testid="voice-state" className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full motion-safe:animate-pulse" style={{ background: labelColour(label) }} />
        {voiceLabelText(label)}
      </span>
      {notice && <span className="max-w-md text-[13px] text-muted">{notice}</span>}
    </div>
  )
}

function labelColour(label: VoiceLabel): string {
  if (label === 'listening' || label === 'hearing') return 'var(--info)'
  return label === 'paused' ? 'var(--faint)' : 'var(--accent)'
}

function Controls({ view, onStopReply, onEnd, onResume }: { view: VoiceView } & Pick<VoiceOverlayProps, 'onStopReply' | 'onEnd' | 'onResume'>) {
  const replyRuns = view.phase === 'generating' || view.phase === 'speaking'
  return (
    <div className="relative flex flex-wrap items-center justify-center gap-2 px-4 pb-5 pt-2">
      {replyRuns && (
        <Button variant="outline" onClick={onStopReply} title="Stop the reply">
          <Square size={14} /> Stop
        </Button>
      )}
      {view.phase === 'idle' && (
        <Button onClick={onResume} title="Listen again">
          <Mic size={14} /> Resume
        </Button>
      )}
      <Button variant="destructive" onClick={onEnd} title="Turn the voice conversation off">
        <PhoneOff size={14} /> End conversation
      </Button>
    </div>
  )
}
