// Settings → Voice → Speech recognition → Manage models…: the whole whisper catalog, to download, cancel or delete
// a model. Which installed model is used is picked in the card; the list stays out of it until asked for.
import type { ReactNode } from 'react'
import { Trash2 } from 'lucide-react'
import type { SttModel, VoiceStatus } from '@contract/voice'
import { useVoiceSetup } from '../../../lib/voice/voice-queries'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '../../../components/ui/dialog'
import { ERR, Percent, ProgressBar, formatSize, onError } from './voice-card-parts'

type SttStatus = VoiceStatus['stt']
type Catalog = Pick<SttStatus, 'models' | 'downloading' | 'downloadError'>

/** Opened by `trigger`, which gets the focus back when it closes. */
export function SpeechModelsDialog({ trigger, open, onOpenChange, stt }: {
  trigger: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  stt: Catalog
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="flex max-h-[85vh] max-w-lg flex-col">
        <DialogHeader className="pr-6">
          <DialogTitle>Speech recognition models</DialogTitle>
          <DialogDescription>
            Speech recognition runs on this machine with whisper.cpp; your voice is not sent anywhere. Bigger models hear
            better and take longer. One is enough.
          </DialogDescription>
        </DialogHeader>
        <ul className="-mx-1 min-h-0 overflow-y-auto px-1">
          {stt.models.map((m) => <ModelRow key={m.id} model={m} catalog={stt} />)}
        </ul>
      </DialogContent>
    </Dialog>
  )
}

function ModelRow({ model, catalog }: { model: SttModel; catalog: Catalog }) {
  const error = catalog.downloadError?.model === model.id ? catalog.downloadError.message : null
  const downloading = catalog.downloading?.model === model.id ? catalog.downloading : null
  return (
    <li className="border-t border-border py-2 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <ModelDescription model={model} />
        <ModelActions model={model} catalog={catalog} />
      </div>
      {downloading && <ProgressBar pct={downloading.pct} />}
      {error && <div className="mt-1 text-[12px]" style={ERR}>{error}</div>}
    </li>
  )
}

function ModelDescription({ model }: { model: SttModel }) {
  return (
    <div className="min-w-0 flex-1 basis-48">
      <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-ink">
        {model.label}
        {model.recommended && <Badge variant="accent" className="normal-case tracking-normal">Recommended</Badge>}
        {model.custom && <Badge className="normal-case tracking-normal">Your file</Badge>}
      </div>
      <div className="text-[12px] text-muted">{modelDetail(model)}</div>
    </div>
  )
}

/** "English only" for a file of the user's own, which has no note to say so. A catalog model's name and note already do. */
function modelDetail(model: SttModel): string {
  const englishOnly = model.custom && !model.multilingual ? ['English only'] : []
  return [formatSize(model.sizeBytes), model.note, ...englishOnly].filter(Boolean).join(' · ')
}

function ModelActions({ model, catalog }: { model: SttModel; catalog: Catalog }) {
  const setup = useVoiceSetup()
  const downloading = catalog.downloading?.model === model.id ? catalog.downloading : null
  if (model.installed) {
    return (
      <Button size="iconSm" variant="ghost" aria-label={`Delete ${model.label}`} onClick={() => setup.deleteModel.mutate(model.id, { onError })}>
        <Trash2 size={14} />
      </Button>
    )
  }
  if (downloading) {
    return (
      <div className="flex items-center gap-2">
        <Percent progress={downloading} />
        <Button size="sm" variant="ghost" aria-label={`Cancel downloading ${model.label}`} onClick={() => setup.cancelDownload.mutate(model.id, { onError })}>
          Cancel
        </Button>
      </div>
    )
  }
  return (
    <Button
      size="sm"
      variant="outline"
      aria-label={`Download ${model.label}`}
      disabled={catalog.downloading !== null}
      onClick={() => setup.downloadModel.mutate(model.id, { onError })}
    >
      Download
    </Button>
  )
}
