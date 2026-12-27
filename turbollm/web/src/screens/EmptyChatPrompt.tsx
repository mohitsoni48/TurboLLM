import { useNavigate } from 'react-router-dom'
import { Download } from 'lucide-react'
import { Button } from '../components/ui/button'
import { track } from '../lib/api'
import { modelsOnceScanned } from '../lib/jev-mode'
import { useLinks, useRemoteModels } from '../lib/link-queries'
import { useModels, useSettings, useStatus } from '../lib/queries'

const DISCOVER_PATH = '/models?tab=discover'

/** What an empty chat with no model loaded says to do next: pick a model, or get one when there is none to pick. */
export function EmptyChatPrompt({ scopedTokenLimited }: { scopedTokenLimited: boolean }) {
  const navigate = useNavigate()
  const status = useStatus().data
  const noModels = useNoModelsAnywhere()
  if (scopedTokenLimited) return <PromptText>Load a model on the host to begin</PromptText>
  // Without a status it is not known yet whether this is a scoped token, which cannot download on the host.
  if (!noModels || !status) return <PromptText>Select a model above to begin</PromptText>
  if (status.downloads.active > 0) {
    return (
      <>
        <PromptText>Your model is still downloading.</PromptText>
        <Button onClick={() => { track('chat', 'show_downloads_from_library'); navigate(DISCOVER_PATH) }}>Open Models</Button>
      </>
    )
  }
  return (
    <>
      <PromptText>There are no models on this machine yet. Download one to begin.</PromptText>
      <Button onClick={() => { track('chat', 'open_discover_handoff'); navigate(DISCOVER_PATH) }}>
        <Download size={14} />
        Download a model
      </Button>
    </>
  )
}

function PromptText({ children }: { children: string }) {
  return <p className="text-[14px] text-muted">{children}</p>
}

/** True only once it is known that neither this machine nor a linked one has a model: false while either list is on its
 *  way, or when asking failed. */
function useNoModelsAnywhere(): boolean {
  const localModels = modelsOnceScanned(useModels().data)
  const noLinkedModels = useNoLinkedModels()
  return localModels?.length === 0 && noLinkedModels
}

function useNoLinkedModels(): boolean {
  const settings = useSettings().query.data
  const links = useLinks().data
  const remoteModels = useRemoteModels()
  if (!settings) return false
  // With Turbo Link off neither list is ever asked for.
  if (settings.experimental?.turboLink !== true) return true
  if (links?.length === 0) return true
  return !remoteModels.isError && remoteModels.data?.length === 0
}
