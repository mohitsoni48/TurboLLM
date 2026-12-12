// Settings → Voice → Voice conversation (beta): the opt-in for the hands-free loop (screens/chat/useConversationMode.ts),
// what it sets aside of the user's own voice settings while it runs, and whether it has what it needs to run.
import { useStatus } from '../../../lib/queries'
import { speaksAndHears } from '../../../lib/spoken-reply'
import { handsFreeOverrides, type HandsFreeOverride } from '../../../lib/voice/hands-free-overrides'
import { useTtsAvailable } from '../../../lib/voice/use-tts'
import { useVoiceStatus } from '../../../lib/voice/voice-queries'
import { useVoiceStore } from '../../../stores/voice'
import { Badge } from '../../../components/ui/badge'
import { AUDIO_MODE_LABEL, CARD, CheckRow, H2, READ_ALOUD_LABEL } from './voice-card-parts'

const SETTING_TITLE: Record<HandsFreeOverride['setting'], string> = {
  audioMode: 'When the model can hear audio',
  autoStop: 'Stop recording when I stop talking',
  autoSend: 'Send as soon as I finish',
  readAloud: 'Read typed replies aloud',
}

/** It opts in here, not by stumbling onto a composer button that sends every spoken message sight unseen. */
export function VoiceConversationCard({ onShowListening }: { onShowListening: () => void }) {
  const conversation = useVoiceStore((s) => s.conversation)
  const setConversation = useVoiceStore((s) => s.setConversation)
  return (
    <section className={CARD}>
      <h2 className={H2}>
        Voice conversation <Badge variant="accent">Beta</Badge>
      </h2>
      <CheckRow
        title="Hands-free voice conversation"
        description="Adds a conversation button next to the microphone. One tap, then just talk: what you say is sent, the reply is read aloud, and the microphone opens for your next turn. Tap the microphone while it speaks to interrupt. Uses the speech-to-text and read-aloud settings below."
        checked={conversation}
        onChange={setConversation}
      />
      <OverriddenSettings />
      <Readiness onShowListening={onShowListening} />
    </section>
  )
}

function OverriddenSettings() {
  const audioMode = useVoiceStore((s) => s.audioMode)
  const autoStop = useVoiceStore((s) => s.autoStop)
  const autoSend = useVoiceStore((s) => s.autoSend)
  const readAloud = useVoiceStore((s) => s.readAloud)
  const modelHearsAndSpeaks = speaksAndHears(useStatus().data?.model, false)
  const overrides = handsFreeOverrides({ audioMode, autoStop, autoSend, readAloud }, { modelHearsAndSpeaks })
  if (overrides.length === 0) return null
  return (
    <div className="border-t border-border py-3">
      <div id="voice-conversation-overrides" className="text-[14px] font-medium text-ink">While a conversation is on</div>
      <ul aria-labelledby="voice-conversation-overrides" className="mt-1 list-disc pl-5 text-[12px] text-muted">
        {overrides.map((o) => <li key={o.setting}>{overrideLine(o)}</li>)}
      </ul>
    </div>
  )
}

function overrideLine(o: HandsFreeOverride): string {
  const { whileOn, yours } = valueTexts(o)
  return `${SETTING_TITLE[o.setting]}: ${whileOn} (yours: ${yours})`
}

function valueTexts(o: HandsFreeOverride): { whileOn: string; yours: string } {
  switch (o.setting) {
    case 'audioMode':
      return { whileOn: AUDIO_MODE_LABEL[o.whileOn], yours: AUDIO_MODE_LABEL[o.yours] }
    case 'readAloud':
      return { whileOn: READ_ALOUD_LABEL[o.whileOn], yours: READ_ALOUD_LABEL[o.yours] }
    default:
      return { whileOn: 'always on', yours: 'off' }
  }
}

function Readiness({ onShowListening }: { onShowListening: () => void }) {
  const sttReady = useVoiceStatus().data?.stt.available === true
  const voiceReady = useTtsAvailable()
  return (
    <div className="border-t border-border pt-3 text-[12px] text-muted">
      <p className="flex flex-wrap items-center gap-x-2">
        {sttReady ? 'Speech-to-text is ready.' : 'Speech-to-text is not set up.'}
        {!sttReady && (
          <button type="button" className="text-[12px] font-medium underline" style={{ color: 'var(--accent)' }} onClick={onShowListening}>
            Set it up
          </button>
        )}
      </p>
      <p>{voiceReady ? 'A voice can read the replies.' : 'This device has no voice to read the replies.'}</p>
    </div>
  )
}
