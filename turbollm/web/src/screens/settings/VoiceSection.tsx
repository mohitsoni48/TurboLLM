// Settings → Voice: the hands-free conversation first, then how TurboLLM hears the user (speech-to-text with whisper.cpp
// on the daemon, and what a recording becomes), how it speaks (the device's own voices), and the rarely used rest. The
// daemon's part is `speechToText` in settings and the voice status; the rest are this browser's preferences
// (stores/voice.ts). Each card is its own file in ./voice.
import { useRef } from 'react'
import { ListeningCard } from './voice/ListeningCard'
import { SpeakingCard } from './voice/SpeakingCard'
import { VoiceAdvanced, type VoiceAdvancedHandle } from './voice/VoiceAdvanced'
import { VoiceConversationCard } from './voice/VoiceConversationCard'

export { formatSize } from './voice/voice-card-parts'

export function VoiceSection() {
  const advanced = useRef<VoiceAdvancedHandle>(null)
  const listening = useRef<HTMLDivElement>(null)
  return (
    <div className="space-y-4">
      <VoiceConversationCard onShowListening={() => listening.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })} />
      <div ref={listening}>
        <ListeningCard onSetUp={() => advanced.current?.openAt('server')} />
      </div>
      <SpeakingCard />
      <VoiceAdvanced ref={advanced} />
    </div>
  )
}
