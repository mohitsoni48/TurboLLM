// The voice conversation's own screen (arch §1.6): a translucent layer over the messages, never over the composer,
// with the orb in the middle, the state under it, the captions, and the few controls a conversation needs. It is the
// activity indicator in voice mode: the streaming bubble's spinner is not shown while it is up (P4-8).
//
// It reads the voice view (lib/voice/voice-view.ts) and nothing else: captions and states change it without the chat
// screen re-rendering. Collapse asks the screen for the pill above the composer.
import { Mic, Minimize2, PhoneOff, Square } from 'lucide-react'
import { useCallback, useRef } from 'react'
import { Button } from '../../../components/ui/button'
import { replyIsRunning } from '../../../lib/voice/conversation-mode'
import type { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import { labelRole, voiceLabelText, type LabelRole, type VoiceLabel, type VoiceView } from '../../../lib/voice/voice-view'
import { VoiceCaptions } from './VoiceCaptions'
import { VoiceOrb } from './VoiceOrb'
import { useVoiceView } from './useVoiceView'

export interface VoiceOverlayProps {
  /** Collapse was pressed: the screen saves the choice and shows the pill. */
  onCollapse: () => void
  /** Stop the reply: still being written, or still being read. */
  onStopReply: () => void
  onEnd: () => void
  /** Listen again after the conversation paused. */
  onResume: () => void
  level: () => AnalyserNode | null
  envelope: TtsEnvelope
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
  const collapse = useRef<HTMLButtonElement>(null)
  // Stop and Resume can disappear while the overlay stays open. Move focus
  // before removal, but only if the keyboard user was on that control.
  const keepFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      if (button === button.ownerDocument.activeElement) collapse.current?.focus({ preventScroll: true })
    }
  }, [])

  return (
    <section aria-label="Voice conversation" data-voice-surface="overlay" className="absolute inset-0 z-20 flex flex-col" style={LAYER_STYLE}>
      <div aria-hidden className="pointer-events-none absolute inset-0" style={GLOW_STYLE} />
      <div className="relative flex justify-end p-2">
        <Button ref={collapse} variant="ghost" size="iconSm" data-voice-surface-toggle aria-label="Collapse the voice view" title="Collapse" onClick={onCollapse}>
          <Minimize2 size={16} />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-hidden px-4">
        <VoiceOrb size="large" label={view.label} level={level} envelope={envelope} />
        <StateLine label={view.label} notice={view.notice} />
        <VoiceCaptions user={view.userCaption} assistant={view.assistantCaption} />
      </div>
      <Controls view={view} keepFocus={keepFocus} onStopReply={onStopReply} onEnd={onEnd} onResume={onResume} />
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

const ROLE_COLOUR: Record<LabelRole, string> = {
  you: 'var(--info)',
  assistant: 'var(--accent)',
  working: 'var(--voice-working)',
  rest: 'var(--faint)',
}

function labelColour(label: VoiceLabel): string {
  return ROLE_COLOUR[labelRole(label)]
}

type ControlsProps = Pick<VoiceOverlayProps, 'onStopReply' | 'onEnd' | 'onResume'> & {
  view: VoiceView
  keepFocus: React.RefCallback<HTMLButtonElement>
}

function Controls({ view, keepFocus, onStopReply, onEnd, onResume }: ControlsProps) {
  const replyRuns = replyIsRunning(view.phase)
  return (
    <div className="relative flex flex-wrap items-center justify-center gap-2 px-4 pb-5 pt-2">
      {replyRuns && (
        <Button ref={keepFocus} variant="outline" onClick={onStopReply} title="Stop the reply">
          <Square size={14} /> Stop
        </Button>
      )}
      {view.phase === 'idle' && (
        <Button ref={keepFocus} onClick={onResume} title="Listen again">
          <Mic size={14} /> Resume
        </Button>
      )}
      <Button variant="destructive" onClick={onEnd} title="Turn the voice conversation off">
        <PhoneOff size={14} /> End conversation
      </Button>
    </div>
  )
}
