// What the Settings → Voice cards share: their look, the rows they are made of, and how a speech-to-text choice is
// saved. Moved out of VoiceSection.tsx when it was split into one file per card.
import type { SttProgress, VoiceStatus } from '@contract/voice'
import { useVoiceStore, type AudioMode, type ReadAloud } from '../../../stores/voice'
import { ApiError } from '../../../lib/api'
import { useSettings, useStatus } from '../../../lib/queries'
import { speaksAndHears } from '../../../lib/spoken-reply'
import { handsFreeOverrides, type HandsFreeOverride } from '../../../lib/voice/hands-free-overrides'
import { useVoiceStatus } from '../../../lib/voice/voice-queries'
import { toast } from '../../../components/ui/sonner'

export const CARD = 'rounded-lg border border-border bg-panel p-4'
/** A card title that shares its header line with something else, which then carries the spacing. */
export const H2_TEXT = 'text-[13px] font-semibold uppercase tracking-wide text-faint'
export const H2 = `mb-3 ${H2_TEXT}`
export const SELECT = 'max-w-full rounded-md border border-border bg-bg px-2 py-1 text-[13px] text-ink outline-none disabled:opacity-60'
export const ERR = { color: 'var(--err)' }

export const IN_CONVERSATION_ALWAYS_ON = 'Always on in a voice conversation'

export const STT_UNAVAILABLE_HERE = 'Speech-to-text cannot be set up from this device.'

/** Said in Speech recognition and in Advanced: the app can only run what it ships, so there is nothing to set up. */
export const APP_BUILT_WITHOUT_STT =
  'This build of the app was made without speech-to-text. A model that hears audio can still take your voice messages as they are.'

/** The labels of the rows whose setting a voice conversation can override. */
export const VOICE_SETTING_TITLE: Record<HandsFreeOverride['setting'], string> = {
  audioMode: 'Audio-capable models',
  autoStop: 'Stop when I stop talking',
  autoSend: 'Send as soon as I finish',
  readAloud: 'Read replies aloud',
}

export const AUDIO_MODE_LABEL: Record<AudioMode, string> = {
  ask: 'Ask each time',
  audio: 'Send the recording as audio',
  text: 'Convert it to text',
}

export const READ_ALOUD_LABEL: Record<ReadAloud, string> = {
  off: 'Only when I ask',
  voice: 'Replies to my voice messages',
  always: 'Every reply',
}

/** How the cards name where whisper runs. */
export const DEVICE_LABEL: Record<'gpu' | 'cpu', string> = { gpu: 'GPU', cpu: 'CPU' }

/** A download size: whole MB below 1 GB, GB with one decimal from there. */
export function formatSize(bytes: number): string {
  const GB = 1024 ** 3
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

export function onError(e: unknown) {
  toast.error(e instanceof ApiError ? e.message : 'That did not work.')
}

/** The Android app runs the whisper-server it was built with and no other (it may only execute its own files). */
export function isAppServer(server: VoiceStatus['stt']['server']): boolean {
  return server.source === 'bundled' || server.hint === 'android'
}

/** What a voice conversation would override of this browser's choices, with the model loaded on this machine now and
 *  the speech-to-text there is, read the way the chat reads them (ChatScreen's modelHears, useVoiceInput's sttAvailable). */
export function useHandsFreeOverrides(): HandsFreeOverride[] {
  const audioMode = useVoiceStore((s) => s.audioMode)
  const autoStop = useVoiceStore((s) => s.autoStop)
  const autoSend = useVoiceStore((s) => s.autoSend)
  const readAloud = useVoiceStore((s) => s.readAloud)
  const model = useStatus().data?.model
  const sttAvailable = useVoiceStatus().data?.stt.available === true
  const ctx = { modelHears: model?.audio === true, modelHearsAndSpeaks: speaksAndHears(model, false), sttAvailable }
  return handsFreeOverrides({ audioMode, autoStop, autoSend, readAloud }, ctx)
}

/** Where setting speech-to-text up goes on from here: the Model row in Speech recognition once a server is there, the server
 *  row in Advanced while one can be had, and nowhere in an Android app built without one. */
export function sttSetUpPath(server: VoiceStatus['stt']['server']): 'server' | 'model' | null {
  if (server.source !== null) return 'model'
  const serverObtainable = server.installable || server.hint === 'homebrew' || server.hint === 'build' || server.customMissing
  return serverObtainable ? 'server' : null
}

/** The daemon's saved speech-to-text settings, and a save that re-reads the voice status worked out from them. */
export function useSpeechToTextSettings() {
  const voiceQ = useVoiceStatus()
  const { query: settingsQ, save } = useSettings()
  // The voice status is worked out from these settings (which model is in use, where whisper-server is), so a save
  // is followed by a fresh read of it: the choice shows as taken at once, not at the next poll.
  const patch = (speechToText: Record<string, unknown>) =>
    save.mutate({ speechToText }, { onError, onSuccess: () => { void voiceQ.refetch() } })
  return { saved: settingsQ.data?.speechToText, patch }
}

/** The 4px bar of EngineProvisionBanner: indeterminate (full width) while the size is unknown. */
export function ProgressBar({ pct }: { pct: number }) {
  return (
    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
      <div
        className={`h-full rounded-full transition-all ${pct < 0 ? 'animate-pulse' : ''}`}
        style={{ width: pct >= 0 ? `${Math.round(pct * 100)}%` : '100%', background: 'var(--accent)' }}
      />
    </div>
  )
}

export function Percent({ progress }: { progress: SttProgress }) {
  return progress.pct >= 0 ? <span className="font-mono text-[12px] text-muted">{Math.round(progress.pct * 100)}%</span> : null
}

/** What a running voice conversation does with a control, said beside it rather than overriding it in silence. */
function ConversationNote({ text }: { text: string }) {
  return <div className="mt-0.5 text-[12px] text-faint">{text}</div>
}

export function SelectRow({ label, hint, note, children }: { label: string; hint?: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border py-3 first:border-t-0">
      <div className="min-w-0 flex-1 basis-56">
        <div className="text-[14px] font-medium text-ink">{label}</div>
        {hint && <div className="text-[12px] text-muted">{hint}</div>}
        {note && <ConversationNote text={note} />}
      </div>
      {children}
    </div>
  )
}

export function CheckRow({ title, description, note, checked, onChange, disabled }: {
  title: string; description: string; note?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-border py-3">
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-ink">{title}</div>
        <div className="text-[12px] text-muted">{description}</div>
        {note && <ConversationNote text={note} />}
      </div>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)] disabled:opacity-60"
      />
    </label>
  )
}
