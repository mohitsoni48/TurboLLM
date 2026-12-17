// Settings → Voice → Voice conversation (beta): the opt-in for the hands-free loop (screens/chat/useConversationMode.ts)
// and how it lets the user interrupt. Whether speech-to-text and a voice are ready is said by their own cards.
import { ECHO_POLICY, currentEngineFamily, type EchoProfile } from '../../../lib/voice/echo-policy'
import { useVoiceStore } from '../../../stores/voice'
import { Badge } from '../../../components/ui/badge'
import { CARD, CheckRow, H2 } from './voice-card-parts'

/** It opts in here, not by stumbling onto a composer button that sends every spoken message sight unseen. */
export function VoiceConversationCard() {
  const conversation = useVoiceStore((s) => s.conversation)
  const setConversation = useVoiceStore((s) => s.setConversation)
  return (
    <section className={CARD}>
      <h2 className={H2}>
        Voice conversation <Badge variant="accent">Beta</Badge>
      </h2>
      <CheckRow
        title="Hands-free conversation"
        description="Adds a conversation button next to the microphone. Tap it and talk: what you say is sent, the reply is read aloud, and the microphone opens for your next turn."
        checked={conversation}
        onChange={setConversation}
      />
      <BargeInRows />
    </section>
  )
}

const OUTPUT_TITLE = 'I’m using'
const HEADPHONES_HINT = 'Use headphones to interrupt by speaking'
const SPEAKERS_HINT = 'On speakers you talk a little longer and louder to interrupt, so the reply’s own voice is not taken for yours.'
const ECHO_PROFILES: EchoProfile[] = ['speakers', 'headphones']
const ECHO_PROFILE_LABEL: Record<EchoProfile, string> = { speakers: 'Speakers', headphones: 'Headphones' }

/** Interrupting by voice, and what the replies come out of. Where this browser cannot tell the user from the reply's
 *  echo on speakers (ECHO_POLICY outcome C), the output row says headphones are needed. */
function BargeInRows() {
  const bargeIn = useVoiceStore((s) => s.bargeIn)
  const setBargeIn = useVoiceStore((s) => s.setBargeIn)
  return (
    <>
      <CheckRow
        title="Interrupt by speaking"
        description="Start talking while a reply is read aloud to stop it. A short “mm-hm” or “okay” lets it carry on."
        checked={bargeIn}
        onChange={setBargeIn}
      />
      <AudioOutputRow />
    </>
  )
}

function AudioOutputRow() {
  const echoProfile = useVoiceStore((s) => s.echoProfile)
  const setEchoProfile = useVoiceStore((s) => s.setEchoProfile)
  const needsHeadphones = echoProfile === 'speakers' && ECHO_POLICY[currentEngineFamily()].speakers === 'C'
  return (
    <div role="radiogroup" aria-labelledby="voice-audio-output" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border py-3">
      <div className="min-w-0 flex-1 basis-56">
        <div id="voice-audio-output" className="text-[14px] font-medium text-ink">{OUTPUT_TITLE}</div>
        <div className="text-[12px] text-muted">{needsHeadphones ? HEADPHONES_HINT : SPEAKERS_HINT}</div>
      </div>
      <div className="flex items-center gap-4">
        {ECHO_PROFILES.map((profile) => (
          <label key={profile} className="flex cursor-pointer items-center gap-1.5 text-[13px] text-ink">
            <input
              type="radio"
              name="voice-audio-output"
              value={profile}
              checked={echoProfile === profile}
              onChange={() => setEchoProfile(profile)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            {ECHO_PROFILE_LABEL[profile]}
          </label>
        ))}
      </div>
    </div>
  )
}
