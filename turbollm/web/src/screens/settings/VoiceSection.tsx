// Settings → Voice: one card per task. The hands-free conversation, what the microphone button does with a recording,
// reading replies aloud, speech recognition (whisper.cpp on the daemon), and the rarely used rest. The daemon's part is
// `speechToText` in settings and the voice status; the rest are this browser's preferences (stores/voice.ts). Each card
// is its own file in ./voice.
import { useRef } from 'react'
import { ReadAloudCard } from './voice/ReadAloudCard'
import { SpeechRecognitionCard } from './voice/SpeechRecognitionCard'
import { VoiceAdvanced, type VoiceAdvancedHandle } from './voice/VoiceAdvanced'
import { VoiceConversationCard } from './voice/VoiceConversationCard'
import { VoiceMessagesCard } from './voice/VoiceMessagesCard'

export { formatSize } from './voice/voice-card-parts'

export function VoiceSection() {
  const advanced = useRef<VoiceAdvancedHandle>(null)
  return (
    <div className="space-y-4">
      <VoiceConversationCard />
      <VoiceMessagesCard />
      <ReadAloudCard />
      <SpeechRecognitionCard onSetUp={() => advanced.current?.openAt('server')} />
      <VoiceAdvanced ref={advanced} />
    </div>
  )
}
