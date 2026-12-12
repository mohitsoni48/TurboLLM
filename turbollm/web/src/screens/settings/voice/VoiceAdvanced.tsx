// Settings → Voice → Advanced: the controls most people never touch. Closed until something here needs the user
// (a custom server path that points at nothing, an install that failed), or until the Listening card's "Set up"
// opens it at the speech-to-text server.
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { ChevronRight } from 'lucide-react'
import type { SttGpuBackend, VoiceStatus } from '@contract/voice'
import { useVoiceSetup, useVoiceStatus } from '../../../lib/voice/voice-queries'
import { useAllTtsVoices, useTtsAvailable } from '../../../lib/voice/use-tts'
import { TURN_PATIENCE_MAX_MS, TURN_PATIENCE_MIN_MS, useVoiceStore } from '../../../stores/voice'
import { Button } from '../../../components/ui/button'
import { CopyButton } from '../../../components/ui/copy-button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../components/ui/collapsible'
import { formatSize } from './ListeningCard'
import { APP_BUILT_WITHOUT_STT, CARD, CheckRow, ERR, Percent, ProgressBar, SELECT, SelectRow, isAppServer, onError, useSpeechToTextSettings } from './voice-card-parts'

type SttServer = VoiceStatus['stt']['server']
export type AdvancedRow = 'server'
export type VoiceAdvancedHandle = { openAt: (row: AdvancedRow) => void }

export function VoiceAdvanced({ ref }: { ref?: Ref<VoiceAdvancedHandle> }) {
  const voiceQ = useVoiceStatus()
  const server = voiceQ.isError ? undefined : voiceQ.data?.stt.server
  const onlineOffered = useOnlineVoicesOffered()
  const conversationOn = useVoiceStore((s) => s.conversation)
  const [openChoice, setOpenChoice] = useState<boolean | null>(null)
  const [scrollTarget, setScrollTarget] = useState<AdvancedRow | null>(null)
  const serverRow = useRef<HTMLDivElement>(null)

  useImperativeHandle(ref, () => ({
    openAt: (row) => {
      setOpenChoice(true)
      setScrollTarget(row)
    },
  }), [])
  useEffect(() => {
    if (scrollTarget !== 'server') return
    serverRow.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setScrollTarget(null)
  }, [scrollTarget])

  if (!server && !onlineOffered && !conversationOn) return null
  const needsAttention = !!server && (server.customMissing || !!server.installError)
  return (
    <Collapsible open={openChoice ?? needsAttention} onOpenChange={setOpenChoice} asChild>
      <section className={CARD}>
        <CollapsibleTrigger className="group flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wide text-faint">
          <ChevronRight size={14} className="transition-transform group-data-[state=open]:rotate-90" />
          Advanced
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          {server && <SpeechToTextServer server={server} ref={serverRow} />}
          {server && <CustomServerPath server={server} />}
          {conversationOn && <TurnPatienceRow />}
          {onlineOffered && <OnlineVoicesRow />}
        </CollapsibleContent>
      </section>
    </Collapsible>
  )
}

/** Worth offering only where the device has both kinds: with no voice of its own it already uses what there is. */
function useOnlineVoicesOffered(): boolean {
  const all = useAllTtsVoices()
  return all.some((v) => !v.local) && all.some((v) => v.local)
}

function SpeechToTextServer({ server, ref }: { server: SttServer; ref: Ref<HTMLDivElement> }) {
  const setup = useVoiceSetup()
  return (
    <div ref={ref} className="border-t border-border py-3 first:border-t-0">
      <div className="text-[14px] font-medium text-ink">whisper.cpp</div>
      {server.installing ? (
        <div className="mt-1">
          <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
            <span>{server.installing.phase === 'extracting' ? 'Unpacking…' : 'Downloading whisper.cpp…'}</span>
            <span className="flex items-center gap-2">
              <Percent progress={server.installing} />
              <Button size="sm" variant="ghost" onClick={() => setup.cancelInstall.mutate(undefined, { onError })}>Cancel</Button>
            </span>
          </div>
          <ProgressBar pct={server.installing.pct} />
        </div>
      ) : server.source === 'managed' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
          <span>Installed by TurboLLM{server.version ? ` · build ${server.version}` : ''}</span>
          <Button size="sm" variant="outline" onClick={() => setup.removeServer.mutate(undefined, { onError })}>Remove</Button>
        </div>
      ) : server.source === 'system' ? (
        <div className="text-[12px] text-muted">Found on this machine</div>
      ) : server.source === 'bundled' ? (
        <div className="text-[12px] text-muted">Included with the app</div>
      ) : server.source === 'custom' ? (
        <div className="text-[12px] text-muted">Using the whisper-server set below</div>
      ) : server.installable ? (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
            <span>Not installed</span>
            <Button size="sm" onClick={() => setup.installServer.mutate(undefined, { onError })}>Install whisper.cpp</Button>
          </div>
          <div className="mt-1 text-[12px] text-faint">About 10 MB, from whisper.cpp&apos;s own release.</div>
        </div>
      ) : server.hint === 'homebrew' ? (
        <div className="text-[12px] text-muted">
          <p>whisper.cpp has no ready-made macOS build. Install it with Homebrew, and TurboLLM will find it:</p>
          <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-border bg-panel-2 px-2 py-1.5">
            <code className="min-w-0 break-all font-mono text-[12px] text-ink">brew install whisper.cpp</code>
            <CopyButton text="brew install whisper.cpp" screen="settings" />
          </div>
        </div>
      ) : server.hint === 'android' ? (
        <div className="text-[12px] text-muted">{APP_BUILT_WITHOUT_STT}</div>
      ) : server.hint === 'build' ? (
        <div className="text-[12px] text-muted">
          There is no ready-made build for this machine. Build whisper.cpp yourself, then set the path to its whisper-server below.
        </div>
      ) : (
        <div className="text-[12px] text-muted">Not installed</div>
      )}
      {server.installError && <div className="mt-1 text-[12px]" style={ERR}>{server.installError}</div>}
      {server.customMissing && <div className="mt-1 text-[12px]" style={ERR}>There is no file at the path set below.</div>}
      {showsGpuBuild(server) && <GpuBuildRow gpuBuild={server.gpuBuild} />}
    </div>
  )
}

/** TurboLLM's own GPU build: beside the managed CPU build, or left installed after that was removed (it can then only
 *  be removed: installing one needs the CPU build to fall back to). One inside the app or of the user's own is not
 *  TurboLLM's to install or remove. */
function showsGpuBuild(server: SttServer): boolean {
  return server.source === 'managed' || (server.source === null && server.gpuBuild.state === 'installed')
}

const GPU_BACKEND_LABEL: Record<SttGpuBackend, string> = {
  cuda: 'CUDA', vulkan: 'Vulkan', metal: 'Metal', opencl: 'OpenCL', rocm: 'ROCm', sycl: 'SYCL',
}

/** The GPU build TurboLLM manages, named by the backend the daemon offers or installed (ADR-503). */
function GpuBuildRow({ gpuBuild }: { gpuBuild: SttServer['gpuBuild'] }) {
  if (gpuBuild.state === 'none' || gpuBuild.backend === null) return null
  return (
    <div className="mt-2 border-t border-border pt-2">
      <div className="text-[13px] font-medium text-ink">GPU build ({GPU_BACKEND_LABEL[gpuBuild.backend]})</div>
      <GpuBuildState gpuBuild={gpuBuild} />
      {gpuBuild.installError && <div className="mt-1 text-[12px]" style={ERR}>{gpuBuild.installError}</div>}
    </div>
  )
}

function GpuBuildState({ gpuBuild }: { gpuBuild: SttServer['gpuBuild'] }) {
  const setup = useVoiceSetup()
  if (gpuBuild.installing) {
    return (
      <div className="mt-1">
        <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
          <span>{gpuBuild.installing.phase === 'extracting' ? 'Unpacking…' : 'Downloading the GPU build…'}</span>
          <span className="flex items-center gap-2">
            <Percent progress={gpuBuild.installing} />
            <Button size="sm" variant="ghost" aria-label="Cancel installing the GPU build" onClick={() => setup.cancelInstall.mutate(undefined, { onError })}>
              Cancel
            </Button>
          </span>
        </div>
        <ProgressBar pct={gpuBuild.installing.pct} />
      </div>
    )
  }
  if (gpuBuild.state === 'installed') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
        <span>Installed</span>
        <Button size="sm" variant="outline" aria-label="Remove the GPU build" onClick={() => setup.removeServer.mutate('gpu', { onError })}>Remove</Button>
      </div>
    )
  }
  const size = gpuBuild.sizeBytes === null ? '' : ` · ${formatSize(gpuBuild.sizeBytes)}`
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
      <span>Not installed{size}</span>
      <Button size="sm" aria-label="Install the GPU build" onClick={() => setup.installServer.mutate('gpu', { onError })}>Install</Button>
    </div>
  )
}

/** A server of the user's own is not the app's to offer; a path saved before stays, so it can be cleared. */
function CustomServerPath({ server }: { server: SttServer }) {
  const { saved, patch } = useSpeechToTextSettings()
  const savedPath = saved?.serverPath ?? ''
  const [pathDraft, setPathDraft] = useState<string | null>(null)
  const [binOpen, setBinOpen] = useState<boolean | null>(null)
  if (isAppServer(server) && savedPath === '') return null
  const draft = pathDraft ?? savedPath
  const open = binOpen ?? (savedPath !== '' || server.customMissing)
  return (
    <Collapsible open={open} onOpenChange={setBinOpen} className="border-t border-border py-3">
      <CollapsibleTrigger className="group flex items-center gap-1.5 text-[13px] font-medium text-ink">
        <ChevronRight size={14} className="transition-transform group-data-[state=open]:rotate-90" />
        Use my own whisper-server
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="text"
            aria-label="Path to whisper-server"
            placeholder="/path/to/whisper-server"
            value={draft}
            onChange={(e) => setPathDraft(e.target.value)}
            className="min-w-0 flex-1 basis-56 rounded-md border border-border bg-bg px-2 py-1 font-mono text-[13px] text-ink outline-none"
          />
          <Button
            size="sm"
            disabled={draft.trim() === savedPath}
            onClick={() => {
              patch({ serverPath: draft.trim() })
              setPathDraft(null)
            }}
          >
            Save
          </Button>
        </div>
        <div className="mt-1 text-[12px] text-muted">Leave empty to let TurboLLM find or install one.</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

const PATIENCE_STEP_MS = 1000
const PATIENCE_CHOICES = Array.from(
  { length: (TURN_PATIENCE_MAX_MS - TURN_PATIENCE_MIN_MS) / PATIENCE_STEP_MS + 1 },
  (_, i) => TURN_PATIENCE_MIN_MS + i * PATIENCE_STEP_MS,
)
const PATIENCE_TITLE = 'Wait after I stop mid-sentence'

/** Smart Turn's ceiling, and the silence that ends a turn when only loudness can be measured (never under 1.6 s). */
function TurnPatienceRow() {
  const patience = useVoiceStore((s) => s.turnPatienceMs)
  const setPatience = useVoiceStore((s) => s.setTurnPatienceMs)
  return (
    <SelectRow
      label={PATIENCE_TITLE}
      hint="In a voice conversation, how long TurboLLM waits at most through a pause that sounds unfinished before it answers. If neither speech-detection model can run on this device, it waits this long after any pause, never less than 1.6 s."
    >
      <select aria-label={PATIENCE_TITLE} value={patience} onChange={(e) => setPatience(Number(e.target.value))} className={SELECT}>
        {PATIENCE_CHOICES.map((ms) => <option key={ms} value={ms}>{ms / 1000} s</option>)}
      </select>
    </SelectRow>
  )
}

function OnlineVoicesRow() {
  const available = useTtsAvailable()
  const onlineVoices = useVoiceStore((s) => s.onlineVoices)
  const setOnlineVoices = useVoiceStore((s) => s.setOnlineVoices)
  return (
    <CheckRow
      title="Allow online voices"
      description="Used only for a language this device has no voice for. An online voice is made on its maker's servers, so the text of the reply is sent there."
      checked={onlineVoices}
      onChange={setOnlineVoices}
      disabled={!available}
    />
  )
}
