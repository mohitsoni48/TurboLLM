// Settings → Voice → Listening: how TurboLLM hears the user. Speech-to-text (whisper.cpp on the daemon: its model,
// language and GPU) and what a recording becomes. Installing the server itself is in Advanced.
import { Trash2 } from 'lucide-react'
import type { SttModel, VoiceStatus } from '@contract/voice'
import { useVoiceSetup, useVoiceStatus } from '../../../lib/voice/voice-queries'
import { AUTO_LANGUAGE, WHISPER_LANGUAGE_NAMES } from '../../../lib/voice/languages'
import { useVoiceStore, type AudioMode } from '../../../stores/voice'
import { Button } from '../../../components/ui/button'
import { Badge } from '../../../components/ui/badge'
import {
  APP_BUILT_WITHOUT_STT, AUDIO_MODE_LABEL, CARD, CheckRow, ERR, H2, IN_CONVERSATION_ALWAYS_ON, Percent, ProgressBar, SELECT, SelectRow, isAppServer, onError,
  STT_UNAVAILABLE_HERE, VOICE_SETTING_TITLE, sttSetUpPath, useHandsFreeOverrides, useSpeechToTextSettings,
} from './voice-card-parts'

type SttStatus = VoiceStatus['stt']

export function ListeningCard({ onSetUp }: { onSetUp: () => void }) {
  return (
    <section className={CARD}>
      <h2 className={H2}>Listening</h2>
      <p className="mb-2 text-[13px] text-muted">
        Turns what you say into a message. It runs on this machine with whisper.cpp; your voice is not sent anywhere.
      </p>
      <SpeechToText onSetUp={onSetUp} />
      <VoiceMessages />
    </section>
  )
}

/** A download size: whole MB below 1 GB, GB with one decimal from there. */
export function formatSize(bytes: number): string {
  const GB = 1024 ** 3
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

function SpeechToText({ onSetUp }: { onSetUp: () => void }) {
  const voiceQ = useVoiceStatus()
  const stt = voiceQ.data?.stt
  if (voiceQ.isError) return <p className="text-[13px] text-muted">{STT_UNAVAILABLE_HERE}</p>
  if (!stt) return <p className="text-[13px] text-muted">Loading…</p>
  return (
    <>
      <SetupStatus stt={stt} onSetUp={onSetUp} />
      <ModelList stt={stt} />
      {stt.available && <ConversationModel stt={stt} />}
      <SpokenLanguage />
      <GpuChoice stt={stt} />
      {stt.error && <div className="border-t border-border pt-3 text-[12px]" style={ERR}>Last problem: {stt.error}</div>}
      {stt.state === 'starting' && <div className="border-t border-border pt-3 text-[12px] text-muted">Loading the speech model…</div>}
    </>
  )
}

/** "Set up" leads to the server, in Advanced, only when one can be had there: a missing model is chosen below, and an
 *  Android app built without speech-to-text says so here instead. */
function SetupStatus({ stt, onSetUp }: { stt: SttStatus; onSetUp: () => void }) {
  const path = stt.available ? 'model' : sttSetUpPath(stt.server)
  return (
    <div className="border-t border-border py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[14px] font-medium text-ink">{stt.available ? 'Ready' : 'Not set up'}</span>
        {path === 'server' && <Button size="sm" onClick={onSetUp}>Set up</Button>}
      </div>
      {path === null && <div className="mt-1 text-[12px] text-muted">{APP_BUILT_WITHOUT_STT}</div>}
    </div>
  )
}

function ModelList({ stt }: { stt: SttStatus }) {
  const setup = useVoiceSetup()
  const { patch } = useSpeechToTextSettings()
  return (
    <div className="border-t border-border py-3">
      <div className="text-[14px] font-medium text-ink">Model</div>
      <div className="mb-1 text-[12px] text-muted">Bigger models hear better and take longer. One is enough.</div>
      <ul>
        {stt.models.map((m) => (
          <ModelRow key={m.id} m={m} stt={stt} setup={setup} onPick={(id) => patch({ model: id })} />
        ))}
      </ul>
    </div>
  )
}

function ModelRow({ m, stt, setup, onPick }: {
  m: SttModel
  stt: SttStatus
  setup: ReturnType<typeof useVoiceSetup>
  onPick: (id: string) => void
}) {
  const downloading = stt.downloading?.model === m.id ? stt.downloading : null
  const error = stt.downloadError?.model === m.id ? stt.downloadError.message : null
  // "English only" for a file of the user's own, which has no note to say so. A catalog model's name and note already do.
  const detail = [formatSize(m.sizeBytes), m.note, ...(m.custom && !m.multilingual ? ['English only'] : [])].filter(Boolean).join(' · ')
  return (
    <li className="border-t border-border py-2 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-ink">
            {m.label}
            {m.recommended && <Badge variant="accent" className="normal-case tracking-normal">Recommended</Badge>}
            {m.custom && <Badge className="normal-case tracking-normal">Your file</Badge>}
          </div>
          <div className="text-[12px] text-muted">{detail}</div>
        </div>
        <div className="flex items-center gap-2">
          {m.installed ? (
            <>
              <input
                type="radio"
                name="stt-model"
                aria-label={`Use ${m.label}`}
                checked={stt.model === m.id}
                onChange={() => onPick(m.id)}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              <Button size="iconSm" variant="ghost" aria-label={`Delete ${m.label}`} onClick={() => setup.deleteModel.mutate(m.id, { onError })}>
                <Trash2 size={14} />
              </Button>
            </>
          ) : downloading ? (
            <>
              <Percent progress={downloading} />
              <Button size="sm" variant="ghost" aria-label={`Cancel downloading ${m.label}`} onClick={() => setup.cancelDownload.mutate(m.id, { onError })}>
                Cancel
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              aria-label={`Download ${m.label}`}
              disabled={stt.downloading !== null}
              onClick={() => setup.downloadModel.mutate(m.id, { onError })}
            >
              Download
            </Button>
          )}
        </div>
      </div>
      {downloading && <ProgressBar pct={downloading.pct} />}
      {error && <div className="mt-1 text-[12px]" style={ERR}>{error}</div>}
    </li>
  )
}

/** The model a hands-free conversation transcribes with: Automatic lets the daemon pick a light one when the dictation
 *  model would not run on the GPU. Which light model that is comes from the status, never worked out here (OR-6). */
function ConversationModel({ stt }: { stt: SttStatus }) {
  const { saved, patch } = useSpeechToTextSettings()
  const choice = saved?.conversationModel ?? ''
  const installed = stt.models.filter((m) => m.installed)
  const missing = choice !== '' && !installed.some((m) => m.id === choice)
  return (
    <>
      <SelectRow label="For voice conversations" hint="A lighter model answers sooner when whisper cannot use the GPU.">
        <select
          aria-label="For voice conversations"
          value={choice}
          onChange={(e) => patch({ conversationModel: e.target.value })}
          className={SELECT}
        >
          <option value="">Automatic (recommended)</option>
          {missing && <option value={choice}>{missingModelLabel(stt, choice)}</option>}
          {installed.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </SelectRow>
      <ConversationModelUse stt={stt} automatic={choice === '' || missing} />
    </>
  )
}

/** A saved model whose file is gone: the daemon uses Automatic instead, and the row says so (ADR-175). */
function missingModelLabel(stt: SttStatus, id: string): string {
  const label = stt.models.find((m) => m.id === id)?.label ?? id
  return `${label} (not installed, using Automatic)`
}

/** "Uses <model> on the CPU/GPU", and the light model to download when Automatic wants one that is not installed. */
function ConversationModelUse({ stt, automatic }: { stt: SttStatus; automatic: boolean }) {
  const setup = useVoiceSetup()
  const label = stt.models.find((m) => m.id === stt.modelFor.conversation)?.label
  const light = stt.models.find((m) => m.id === stt.conversationLightModel)
  const offerLight = automatic && stt.nextDevice?.device === 'cpu' && light !== undefined && !light.installed
  if (!(label && stt.nextDevice) && !offerLight) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-[12px] text-muted">
      {label && stt.nextDevice && <span>Uses {label} on the {stt.nextDevice.device === 'gpu' ? 'GPU' : 'CPU'}</span>}
      {offerLight && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Download ${light.label} for voice conversations`}
          disabled={stt.downloading !== null}
          onClick={() => setup.downloadModel.mutate(light.id, { onError })}
        >
          Download {light.label}
        </Button>
      )}
    </div>
  )
}

function SpokenLanguage() {
  const { saved, patch } = useSpeechToTextSettings()
  const languages = Object.entries(WHISPER_LANGUAGE_NAMES).sort((a, b) => a[1].localeCompare(b[1]))
  return (
    <SelectRow label="Language" hint="The language you speak. Auto-detect works for most; pick one if it guesses wrong.">
      <select
        aria-label="Spoken language"
        value={saved?.language ?? AUTO_LANGUAGE}
        onChange={(e) => patch({ language: e.target.value })}
        className={SELECT}
      >
        <option value={AUTO_LANGUAGE}>Auto-detect</option>
        {languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>
    </SelectRow>
  )
}

/** Offered where the daemon says the option does something: in the app, only when it was built with its GPU server. */
function GpuChoice({ stt }: { stt: SttStatus }) {
  const { saved, patch } = useSpeechToTextSettings()
  const { server } = stt
  const inApp = isAppServer(server)
  return (
    <>
      {server.gpu && (
        <CheckRow
          title="Use the GPU"
          description={inApp
            ? 'Runs whisper on the phone’s GPU through Vulkan. It helps most with the larger models, and not every phone’s graphics driver manages it: if it cannot start, the CPU is used.'
            : 'Faster with the larger models, but it takes video memory from the chat model. Leave off unless transcription feels slow.'}
          checked={saved?.gpu ?? false}
          onChange={(gpu) => patch({ gpu })}
        />
      )}
      <GpuUse stt={stt} gpuOn={saved?.gpu === true} />
      {server.gpuError && <div className="pb-3 text-[12px]" style={ERR}>{server.gpuError}</div>}
    </>
  )
}

/** Where whisper really runs with the switch on, from what it reported and why the next start picks its device
 *  (ADR-175): the switch alone never claims the GPU. */
function GpuUse({ stt, gpuOn }: { stt: SttStatus; gpuOn: boolean }) {
  const sentence = gpuOn ? gpuUseSentence(stt) : null
  if (!sentence) return null
  return <div className="pb-3 text-[12px] text-muted">{sentence}</div>
}

/** While the daemon warms the GPU in the background (OR-24) that work is what is happening, whatever ran last. */
function gpuUseSentence({ runningOn, nextDevice, server, gpuWarmup }: SttStatus): string | null {
  if (gpuWarmup) return 'Preparing the GPU…'
  if (runningOn?.device === 'gpu') return `Running on ${runningOn.name}${runningOn.memory === 'shared' ? ' (shares system memory)' : ''}`
  if (nextDevice?.reason === 'not_enough_vram' && nextDevice.freeVramMb !== null) {
    return `On, but there is not enough free GPU memory (${nextDevice.freeVramMb} MB free, ${nextDevice.needMb} MB needed). Using the CPU.`
  }
  if (nextDevice?.reason !== 'no_gpu_build') return null
  if (server.gpuBuild.state === 'available') return 'On, but this whisper build has no GPU support. Install the GPU build in Advanced.'
  if (server.gpuBuild.state === 'none') return 'There is no GPU build of whisper.cpp for this computer. Using the CPU.'
  return null
}

function VoiceMessages() {
  const audioMode = useVoiceStore((s) => s.audioMode)
  const setAudioMode = useVoiceStore((s) => s.setAudioMode)
  const autoStop = useVoiceStore((s) => s.autoStop)
  const setAutoStop = useVoiceStore((s) => s.setAutoStop)
  const autoSend = useVoiceStore((s) => s.autoSend)
  const setAutoSend = useVoiceStore((s) => s.setAutoSend)
  const audioModeNote = useAudioModeNote()
  return (
    <div className="mt-2 border-t border-border pt-3">
      <h3 className="text-[13px] font-semibold text-ink">Voice messages</h3>
      <SelectRow
        label={VOICE_SETTING_TITLE.audioMode}
        hint="Some models take a recording as it is and hear your voice. Converting it to text first gives a message you can read and edit, and uses fewer tokens."
        note={audioModeNote}
      >
        <select aria-label={VOICE_SETTING_TITLE.audioMode} value={audioMode} onChange={(e) => setAudioMode(e.target.value as AudioMode)} className={SELECT}>
          {AUDIO_MODES.map((mode) => <option key={mode} value={mode}>{AUDIO_MODE_LABEL[mode]}</option>)}
        </select>
      </SelectRow>
      <CheckRow
        title={VOICE_SETTING_TITLE.autoStop}
        description="The recording ends by itself after a moment of silence."
        note={IN_CONVERSATION_ALWAYS_ON}
        checked={autoStop}
        onChange={setAutoStop}
      />
      <CheckRow
        title={VOICE_SETTING_TITLE.autoSend}
        description="Skips the look before sending. Off, the words land in the message box for you to check."
        note={IN_CONVERSATION_ALWAYS_ON}
        checked={autoSend}
        onChange={setAutoSend}
      />
    </div>
  )
}

const AUDIO_MODES: AudioMode[] = ['ask', 'audio', 'text']

/** Said only where a conversation sets the user's choice aside. */
function useAudioModeNote(): string | undefined {
  for (const o of useHandsFreeOverrides()) {
    if (o.setting === 'audioMode') return `In a voice conversation: ${AUDIO_MODE_LABEL[o.whileOn]}`
  }
  return undefined
}
