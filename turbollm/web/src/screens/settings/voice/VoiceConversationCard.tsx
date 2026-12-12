// Settings → Voice → Voice conversation (beta): the opt-in for the hands-free loop (screens/chat/useConversationMode.ts),
// what it sets aside of the user's own voice settings while it runs, and whether it has what it needs to run.
import { ECHO_POLICY, currentEngineFamily, type EchoProfile } from '../../../lib/voice/echo-policy'
import type { HandsFreeOverride } from '../../../lib/voice/hands-free-overrides'
import { useTtsAvailable } from '../../../lib/voice/use-tts'
import { useVoiceStatus } from '../../../lib/voice/voice-queries'
import { useVoiceStore } from '../../../stores/voice'
import { Badge } from '../../../components/ui/badge'
import {
  AUDIO_MODE_LABEL, CARD, CheckRow, H2, READ_ALOUD_LABEL, SELECT, STT_UNAVAILABLE_HERE, SelectRow, VOICE_SETTING_TITLE, sttSetUpPath,
  useHandsFreeOverrides,
} from './voice-card-parts'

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
      <BargeInRows />
      <OverriddenSettings />
      <Readiness onShowListening={onShowListening} />
    </section>
  )
}

const SENSITIVITY_TITLE = 'Sensitivity'
const HEADPHONES_HINT = 'Use headphones to interrupt by speaking'
const SENSITIVITY_HINT = 'On speakers you need to talk a little longer and louder, so the reply\'s own voice is not taken for yours.'
const ECHO_PROFILE_LABEL: Record<EchoProfile, string> = { speakers: 'Speakers', headphones: 'Headphones' }

/** Interrupting by voice, and what the replies come out of. Where this browser cannot tell the user from the reply's
 *  echo on speakers (ECHO_POLICY outcome C), the sensitivity row says headphones are needed. */
function BargeInRows() {
  const bargeIn = useVoiceStore((s) => s.bargeIn)
  const setBargeIn = useVoiceStore((s) => s.setBargeIn)
  const echoProfile = useVoiceStore((s) => s.echoProfile)
  const setEchoProfile = useVoiceStore((s) => s.setEchoProfile)
  const needsHeadphones = echoProfile === 'speakers' && ECHO_POLICY[currentEngineFamily()].speakers === 'C'
  return (
    <>
      <CheckRow
        title="Let me interrupt by speaking"
        description="Start talking while a reply is read aloud to stop it and say something else. A short “mm-hm” or “okay” lets it carry on."
        checked={bargeIn}
        onChange={setBargeIn}
      />
      <SelectRow label={SENSITIVITY_TITLE} hint={needsHeadphones ? HEADPHONES_HINT : SENSITIVITY_HINT}>
        <select aria-label={SENSITIVITY_TITLE} value={echoProfile} onChange={(e) => setEchoProfile(e.target.value as EchoProfile)} className={SELECT}>
          {(['speakers', 'headphones'] as const).map((p) => <option key={p} value={p}>{ECHO_PROFILE_LABEL[p]}</option>)}
        </select>
      </SelectRow>
    </>
  )
}

function OverriddenSettings() {
  const overrides = useHandsFreeOverrides()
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
  return `${VOICE_SETTING_TITLE[o.setting]}: ${whileOn} (yours: ${yours})`
}

function valueTexts(o: HandsFreeOverride): { whileOn: string; yours: string } {
  switch (o.setting) {
    case 'audioMode':
      return { whileOn: AUDIO_MODE_LABEL[o.whileOn], yours: AUDIO_MODE_LABEL[o.yours] }
    case 'readAloud':
      return { whileOn: READ_ALOUD_LABEL[o.whileOn], yours: READ_ALOUD_LABEL[o.yours] }
    case 'autoStop':
    case 'autoSend':
      return { whileOn: switchText(o.whileOn), yours: switchText(o.yours) }
  }
  const unhandled: never = o
  throw new Error(`No text for the override of ${JSON.stringify(unhandled)}`)
}

function switchText(on: boolean): string {
  return on ? 'always on' : 'off'
}

function Readiness({ onShowListening }: { onShowListening: () => void }) {
  const voiceReady = useTtsAvailable()
  return (
    <div className="border-t border-border pt-3 text-[12px] text-muted">
      <SpeechToTextReadiness onShowListening={onShowListening} />
      <p>{voiceReady ? 'A voice can read the replies.' : 'This device has no voice to read the replies.'}</p>
    </div>
  )
}

const DEVICE_NAME = { gpu: 'GPU', cpu: 'CPU' } as const

/** "Set it up" is offered only where there is something to set up; otherwise the line says why not. Nothing is said
 *  until the voice status has been read once, so the first paint does not claim it is not set up. */
function SpeechToTextReadiness({ onShowListening }: { onShowListening: () => void }) {
  const voiceQ = useVoiceStatus()
  const stt = voiceQ.data?.stt
  if (voiceQ.isError) return <p>{STT_UNAVAILABLE_HERE}</p>
  if (!stt) return null
  if (stt.available) return <p>{stt.runningOn ? `Speech-to-text is ready, on the ${DEVICE_NAME[stt.runningOn.device]}.` : 'Speech-to-text is ready.'}</p>
  if (sttSetUpPath(stt.server) === null) return <p>{STT_UNAVAILABLE_HERE}</p>
  return (
    <p className="flex flex-wrap items-center gap-x-2">
      Speech-to-text is not set up.
      <button type="button" className="text-[12px] font-medium underline" style={{ color: 'var(--accent)' }} onClick={onShowListening}>
        Set it up
      </button>
    </p>
  )
}
