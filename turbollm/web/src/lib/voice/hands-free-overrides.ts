// Which of the user's voice settings a running hands-free conversation sets aside, and to what. The rules themselves
// live where the conversation runs (useVoiceInput's route and start, ChatScreen's send): this only names them, so
// Settings can say so beside each control instead of overriding it in silence.
import type { AudioMode, ReadAloud } from '../../stores/voice'

/** The voice store's choices a conversation can override; the store's state satisfies it. */
export type VoiceChoices = {
  audioMode: AudioMode
  autoStop: boolean
  autoSend: boolean
  readAloud: ReadAloud
}

export type HandsFreeOverride =
  | { setting: 'audioMode'; yours: AudioMode; whileOn: AudioMode }
  | { setting: 'autoStop'; yours: boolean; whileOn: true }
  | { setting: 'autoSend'; yours: boolean; whileOn: true }
  | { setting: 'readAloud'; yours: ReadAloud; whileOn: 'always' }

/** What decides where a conversation's recording goes (useVoiceInput's route). */
export type ConversationContext = {
  /** The loaded model takes a recording as audio. */
  modelHears: boolean
  /** The loaded model hears a recording and answers aloud: its turn is the pure-voice route (ADR-485 D2). */
  modelHearsAndSpeaks: boolean
  /** A recording can be transcribed now (whisper-server and a model are both there). */
  sttAvailable: boolean
}

/** The overridden settings, in the order Settings shows them; a setting that already matches is not listed. */
export function handsFreeOverrides(choices: VoiceChoices, ctx: ConversationContext): HandsFreeOverride[] {
  const conversationChoices: HandsFreeOverride[] = [
    { setting: 'audioMode', yours: choices.audioMode, whileOn: audioModeWhileOn(choices.audioMode, ctx) },
    { setting: 'autoStop', yours: choices.autoStop, whileOn: true },
    { setting: 'autoSend', yours: choices.autoSend, whileOn: true },
    { setting: 'readAloud', yours: choices.readAloud, whileOn: 'always' },
  ]
  return conversationChoices.filter((o) => o.yours !== o.whileOn)
}

/** A model that hears gets the recording itself when it also speaks, or when there is nothing to transcribe with. */
function audioModeWhileOn(audioMode: AudioMode, ctx: ConversationContext): AudioMode {
  if (ctx.modelHearsAndSpeaks) return 'audio'
  if (ctx.modelHears && !ctx.sttAvailable) return 'audio'
  return audioMode === 'ask' ? 'text' : audioMode
}
