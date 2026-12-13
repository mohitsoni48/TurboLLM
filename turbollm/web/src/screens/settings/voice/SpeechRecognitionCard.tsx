// Settings → Voice → Speech recognition: how TurboLLM turns the user's voice into text (whisper.cpp on the daemon).
// One status line in the header; the model, the conversation model, the language and the GPU below it; the whole
// catalog behind Manage models…. Installing the server itself is in Advanced.
import { useState } from 'react'
import type { VoiceStatus } from '@contract/voice'
import { useVoiceSetup, useVoiceStatus } from '../../../lib/voice/voice-queries'
import { AUTO_LANGUAGE, WHISPER_LANGUAGE_NAMES } from '../../../lib/voice/languages'
import { Button } from '../../../components/ui/button'
import {
  APP_BUILT_WITHOUT_STT, CARD, CheckRow, DEVICE_LABEL, ERR, H2_TEXT, Percent, ProgressBar, SELECT, SelectRow, STT_UNAVAILABLE_HERE,
  formatSize, isAppServer, onError, sttSetUpPath, useSpeechToTextSettings,
} from './voice-card-parts'
import { SpeechModelsDialog } from './SpeechModelsDialog'

type SttStatus = VoiceStatus['stt']

export function SpeechRecognitionCard({ onSetUp }: { onSetUp: () => void }) {
  const voiceQ = useVoiceStatus()
  // A failed poll keeps the last good status (a daemon restart must not close an open Manage models… dialog).
  const stt = voiceQ.data?.stt
  const unreadable = voiceQ.isError && !stt
  return (
    <section className={CARD}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className={H2_TEXT}>Speech recognition</h2>
        <SpeechStatus stt={stt} unreadable={unreadable} onSetUp={onSetUp} />
      </div>
      {unreadable && <p className="text-[13px] text-muted">{STT_UNAVAILABLE_HERE}</p>}
      {stt && <SpeechRecognitionRows stt={stt} />}
    </section>
  )
}

/** "Set up" leads to the server, in Advanced, only when one can be had there: a missing model is offered in the Model
 *  row, and an Android app built without speech-to-text says so in the card instead. */
function SpeechStatus({ stt, unreadable, onSetUp }: { stt: SttStatus | undefined; unreadable: boolean; onSetUp: () => void }) {
  const gpuOn = useSpeechToTextSettings().saved?.gpu === true
  const offerSetUp = stt !== undefined && !stt.available && sttSetUpPath(stt.server) === 'server'
  return (
    <div className="flex items-center gap-2">
      <span role="status" className="text-[12px] text-muted">{speechStatusText(stt, unreadable, gpuOn)}</span>
      {offerSetUp && <Button size="sm" onClick={onSetUp}>Set up</Button>}
    </div>
  )
}

/** While the daemon warms the GPU in the background (OR-24) that work is what is happening, whatever ran last. */
function speechStatusText(stt: SttStatus | undefined, unreadable: boolean, gpuOn: boolean): string {
  if (unreadable) return 'Not available'
  if (!stt) return 'Loading…'
  if (!stt.available) return 'Not set up'
  if (gpuOn && stt.gpuWarmup) return 'Preparing the GPU…'
  if (stt.state === 'starting') return 'Loading the speech model…'
  return readyText(stt.runningOn)
}

/** Where whisper really ran, from its own output (ADR-175): the GPU switch alone never claims the GPU. */
function readyText(runningOn: SttStatus['runningOn']): string {
  if (!runningOn) return 'Ready'
  if (runningOn.device === 'cpu') return `Ready · ${DEVICE_LABEL.cpu}`
  const shared = runningOn.memory === 'shared' ? ', shares system memory' : ''
  return `Ready · ${DEVICE_LABEL.gpu} (${runningOn.name}${shared})`
}

function SpeechRecognitionRows({ stt }: { stt: SttStatus }) {
  const builtWithout = !stt.available && sttSetUpPath(stt.server) === null
  return (
    <>
      {builtWithout && <p className="mb-2 text-[12px] text-muted">{APP_BUILT_WITHOUT_STT}</p>}
      <DictationModel stt={stt} />
      <DownloadInFlight stt={stt} />
      {stt.available && <ConversationModel stt={stt} />}
      <SpokenLanguage />
      <GpuChoice stt={stt} />
      {stt.error && <div className="border-t border-border py-3 text-[12px]" style={ERR}>Last problem: {stt.error}</div>}
      <ManageModels stt={stt} />
    </>
  )
}

const MODEL_TITLE = 'Model'

/** The model dictation uses, picked among the installed ones; the recommended one to download while there are none. */
function DictationModel({ stt }: { stt: SttStatus }) {
  const { patch } = useSpeechToTextSettings()
  const installed = stt.models.filter((m) => m.installed)
  if (installed.length === 0) return <RecommendedModel stt={stt} />
  return (
    <SelectRow label={MODEL_TITLE} hint="Bigger models hear better and take longer.">
      <select aria-label={MODEL_TITLE} value={stt.model} onChange={(e) => patch({ model: e.target.value })} className={SELECT}>
        {installed.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
    </SelectRow>
  )
}

function RecommendedModel({ stt }: { stt: SttStatus }) {
  const setup = useVoiceSetup()
  const recommended = stt.models.find((m) => m.recommended) ?? stt.models[0]
  if (!recommended) return null
  return (
    <SelectRow label={MODEL_TITLE} hint="No model is installed yet. This one suits most people.">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium text-ink">{recommended.label}</span>
        <span className="text-[12px] text-muted">{formatSize(recommended.sizeBytes)}</span>
        <Button
          size="sm"
          aria-label={`Download ${recommended.label}`}
          disabled={stt.downloading !== null}
          onClick={() => setup.downloadModel.mutate(recommended.id, { onError })}
        >
          Download
        </Button>
      </div>
    </SelectRow>
  )
}

/** A download started here or in Manage models… stays in sight with the dialog closed. */
function DownloadInFlight({ stt }: { stt: SttStatus }) {
  const setup = useVoiceSetup()
  const { downloading, downloadError } = stt
  if (downloading) {
    const label = modelLabel(stt, downloading.model)
    return (
      <div className="pb-3">
        <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
          <span>{`Downloading ${label}…`}</span>
          <span className="flex items-center gap-2">
            <Percent progress={downloading} />
            <Button size="sm" variant="ghost" aria-label={`Cancel downloading ${label}`} onClick={() => setup.cancelDownload.mutate(downloading.model, { onError })}>
              Cancel
            </Button>
          </span>
        </div>
        <ProgressBar pct={downloading.pct} />
      </div>
    )
  }
  if (!downloadError) return null
  return <div className="pb-3 text-[12px]" style={ERR}>{`${modelLabel(stt, downloadError.model)} did not download: ${downloadError.message}`}</div>
}

function modelLabel(stt: SttStatus, id: string): string {
  return stt.models.find((m) => m.id === id)?.label ?? id
}

const CONVERSATION_MODEL_TITLE = 'In conversations'

/** The model a hands-free conversation transcribes with: Automatic lets the daemon pick a light one when the dictation
 *  model would not run on the GPU. Which light model that is comes from the status, never worked out here (OR-6). */
function ConversationModel({ stt }: { stt: SttStatus }) {
  const { saved, patch } = useSpeechToTextSettings()
  const choice = saved?.conversationModel ?? ''
  const installed = stt.models.filter((m) => m.installed)
  const missing = choice !== '' && !installed.some((m) => m.id === choice)
  const automatic = choice === '' || missing
  return (
    <>
      <SelectRow label={CONVERSATION_MODEL_TITLE} hint="A lighter model answers sooner when whisper cannot use the GPU.">
        <select aria-label={CONVERSATION_MODEL_TITLE} value={choice} onChange={(e) => patch({ conversationModel: e.target.value })} className={SELECT}>
          <option value="">{automaticLabel(stt, automatic)}</option>
          {missing && <option value={choice}>{`${modelLabel(stt, choice)} (not installed, using Automatic)`}</option>}
          {installed.map((m) => <option key={m.id} value={m.id}>{m.id === choice ? `${m.label}${nextDeviceText(stt)}` : m.label}</option>)}
        </select>
      </SelectRow>
      {automatic && <LightModelOffer stt={stt} />}
    </>
  )
}

/** "Automatic · <model> on the CPU/GPU" while Automatic is what a conversation uses (a saved model that is gone is
 *  Automatic too, ADR-175); just "Automatic" while the user's own choice is. */
function automaticLabel(stt: SttStatus, automatic: boolean): string {
  const label = stt.models.find((m) => m.id === stt.modelFor.conversation)?.label
  if (!automatic || !label) return 'Automatic'
  return `Automatic · ${label}${nextDeviceText(stt)}`
}

/** " on the CPU/GPU": where the next conversation start runs, said beside the model it runs. */
function nextDeviceText({ nextDevice }: SttStatus): string {
  return nextDevice ? ` on the ${DEVICE_LABEL[nextDevice.device]}` : ''
}

/** The light model to download when Automatic wants one on the CPU that is not installed. */
function LightModelOffer({ stt }: { stt: SttStatus }) {
  const setup = useVoiceSetup()
  const light = stt.models.find((m) => m.id === stt.conversationLightModel)
  if (stt.nextDevice?.device !== 'cpu' || light === undefined || light.installed) return null
  return (
    <div className="flex justify-end pb-3">
      <Button
        size="sm"
        variant="outline"
        aria-label={`Download ${light.label} for voice conversations`}
        disabled={stt.downloading !== null}
        onClick={() => setup.downloadModel.mutate(light.id, { onError })}
      >
        Download {light.label}
      </Button>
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
  const gpuOn = saved?.gpu === true
  const fallback = gpuOn ? gpuFallbackSentence(stt) : null
  return (
    <>
      {server.gpu && (
        <CheckRow
          title="Use the GPU"
          description={isAppServer(server)
            ? 'Runs whisper on the phone’s GPU through Vulkan. It helps most with the larger models, and not every phone’s graphics driver manages it: if it cannot start, the CPU is used.'
            : 'Faster with the larger models, but it takes video memory from the chat model. Leave off unless transcription feels slow.'}
          checked={gpuOn}
          onChange={(gpu) => patch({ gpu })}
        />
      )}
      {fallback && <div className="pb-3 text-[12px] text-muted">{fallback}</div>}
      {server.gpuError && <div className="pb-3 text-[12px]" style={ERR}>{server.gpuError}</div>}
    </>
  )
}

/** Why whisper will use the CPU with the switch on (ADR-175). Where it did run is the header's status line. Not said
 *  while whisper runs on the GPU (the free memory then counts its own as used, and the running process is reused) nor
 *  while a warm-up holds the GPU: the header's "Preparing the GPU…" is then the only GPU line. */
function gpuFallbackSentence({ nextDevice, server, runningOn, gpuWarmup }: SttStatus): string | null {
  if (gpuWarmup || runningOn?.device === 'gpu') return null
  if (nextDevice?.reason === 'not_enough_vram' && nextDevice.freeVramMb !== null) {
    return `On, but there is not enough free GPU memory (${nextDevice.freeVramMb} MB free, ${nextDevice.needMb} MB needed). Using the CPU.`
  }
  if (nextDevice?.reason !== 'no_gpu_build') return null
  if (server.gpuBuild.state === 'available') return 'On, but this whisper build has no GPU support. Install the GPU build in Advanced.'
  if (server.gpuBuild.state === 'none') return 'There is no GPU build of whisper.cpp for this computer. Using the CPU.'
  return null
}

function ManageModels({ stt }: { stt: SttStatus }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-border pt-3">
      <SpeechModelsDialog
        trigger={<Button size="sm" variant="outline">Manage models…</Button>}
        open={open}
        onOpenChange={setOpen}
        stt={stt}
      />
    </div>
  )
}
