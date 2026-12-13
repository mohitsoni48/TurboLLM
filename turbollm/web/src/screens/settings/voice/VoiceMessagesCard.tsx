// Settings → Voice → Voice messages: what the chat's microphone button does with a recording. These are this
// browser's preferences (stores/voice.ts); a voice conversation sets some aside, and each such row says so.
import { useVoiceStore, type AudioMode } from '../../../stores/voice'
import {
  AUDIO_MODE_LABEL, CARD, CheckRow, H2, IN_CONVERSATION_ALWAYS_ON, SELECT, SelectRow, VOICE_SETTING_TITLE, useHandsFreeOverrides,
} from './voice-card-parts'

export function VoiceMessagesCard() {
  return (
    <section className={CARD}>
      <h2 className={H2}>
        Voice messages <span className="font-normal normal-case tracking-normal">(mic button)</span>
      </h2>
      <AutoStopRow />
      <AutoSendRow />
      <AudioModeRow />
    </section>
  )
}

function AutoStopRow() {
  const autoStop = useVoiceStore((s) => s.autoStop)
  const setAutoStop = useVoiceStore((s) => s.setAutoStop)
  return (
    <CheckRow
      title={VOICE_SETTING_TITLE.autoStop}
      description="The recording ends by itself after a moment of silence."
      note={IN_CONVERSATION_ALWAYS_ON}
      checked={autoStop}
      onChange={setAutoStop}
    />
  )
}

function AutoSendRow() {
  const autoSend = useVoiceStore((s) => s.autoSend)
  const setAutoSend = useVoiceStore((s) => s.setAutoSend)
  return (
    <CheckRow
      title={VOICE_SETTING_TITLE.autoSend}
      description="Skips the look before sending. Off, the words land in the message box for you to check."
      note={IN_CONVERSATION_ALWAYS_ON}
      checked={autoSend}
      onChange={setAutoSend}
    />
  )
}

const AUDIO_MODES: AudioMode[] = ['ask', 'audio', 'text']

function AudioModeRow() {
  const audioMode = useVoiceStore((s) => s.audioMode)
  const setAudioMode = useVoiceStore((s) => s.setAudioMode)
  return (
    <SelectRow
      label={VOICE_SETTING_TITLE.audioMode}
      hint="A model that hears audio can take the recording as it is. Converting it to text first gives a message you can read and edit, and uses fewer tokens."
      note={useAudioModeNote()}
    >
      <select aria-label={VOICE_SETTING_TITLE.audioMode} value={audioMode} onChange={(e) => setAudioMode(e.target.value as AudioMode)} className={SELECT}>
        {AUDIO_MODES.map((mode) => <option key={mode} value={mode}>{AUDIO_MODE_LABEL[mode]}</option>)}
      </select>
    </SelectRow>
  )
}

/** Said only where a conversation sets the user's choice aside. */
function useAudioModeNote(): string | undefined {
  for (const o of useHandsFreeOverrides()) {
    if (o.setting === 'audioMode') return `In a voice conversation: ${AUDIO_MODE_LABEL[o.whileOn]}`
  }
  return undefined
}
