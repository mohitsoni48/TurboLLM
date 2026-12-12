// The words of the conversation as it happens, under the orb: the user's last turn, and the sentence being read with
// the part already said in full ink. Not a live region: the same words are in the transcript, and a screen reader
// reading both would say everything twice (the status announcer says what state the conversation is in).
import type { AssistantCaption } from '../../../lib/voice/voice-view'

export interface VoiceCaptionsProps {
  user: string
  assistant: AssistantCaption | null
}

export function VoiceCaptions({ user, assistant }: VoiceCaptionsProps) {
  return (
    <div aria-live="off" className="flex w-full max-w-xl flex-col items-center gap-2 px-4 text-center">
      {user && (
        <p data-testid="caption-user" className="line-clamp-2 text-sm text-info">
          {user}
        </p>
      )}
      {assistant && <AssistantLine caption={assistant} />}
    </div>
  )
}

function AssistantLine({ caption }: { caption: AssistantCaption }) {
  const said = Math.min(caption.text.length, Math.max(0, caption.spokenTo))
  return (
    <p data-testid="caption-assistant" className="line-clamp-3 text-base leading-relaxed">
      <span data-testid="caption-spoken" className="text-ink transition-colors duration-150">{caption.text.slice(0, said)}</span>
      <span data-testid="caption-unspoken" className="text-faint">{caption.text.slice(said)}</span>
    </p>
  )
}
