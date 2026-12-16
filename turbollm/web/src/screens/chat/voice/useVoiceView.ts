// The voice view (lib/voice/voice-view.ts) for a component: re-renders only the component that reads it. Kept here so
// the store itself stays free of React.
import { useSyncExternalStore } from 'react'
import { voiceView, type VoiceView } from '../../../lib/voice/voice-view'

export function useVoiceView(): VoiceView {
  return useSyncExternalStore(voiceView.subscribe, voiceView.get)
}
