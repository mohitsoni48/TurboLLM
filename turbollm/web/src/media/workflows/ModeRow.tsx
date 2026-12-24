// One mode card of the Workflows section (MGWF-C-001-005, MGWF-C-010, MGWF-C-011, MGWF-C-020-031, MGWF-C-074): a header
// with the mode title, the one readiness badge (part of the card's accessible name) and Check again; a body with only
// what that readiness needs (the waiting version, the missing node types and files or the files to put in by hand,
// Download models, Remove downloaded models, the download set and its notes); then the list of workflows. What shows
// where comes from the card view (card-view.ts, MGWF-C-112).
import type { DownloadSet, ManualFile, ModeCapabilities, WorkflowCapability, WorkflowMode } from '@contract/media-workflows'
import { type ReactNode, useId } from 'react'
import { SettingsCard } from '../../components/settings/settings-section'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { type CardBodyPart, type CardView, cardView, type MissingFile } from './card-view'
import { DownloadLines } from './DownloadLines'
import { type MgwfText, useMgwfText } from './mgwf-text'
import { readinessText } from './readiness-text'
import { type ItemActions, WorkflowItem } from './WorkflowItem'

export interface RowActions {
  recheck(): void
  download(): void
  removeModels(): void
  item(workflow: WorkflowCapability): ItemActions
}

export function ModeRow({
  mode,
  capabilities,
  download,
  removedNote,
  actions,
}: {
  mode: WorkflowMode
  capabilities: ModeCapabilities
  download: DownloadSet | null
  removedNote: string | null
  actions: RowActions | null
}) {
  const text = useMgwfText()
  const titleId = useId()
  const badgeId = useId()
  const view = cardView(capabilities, actions !== null)
  return (
    <SettingsCard as="fieldset" data-testid={`mgwf.row.${mode}`} aria-labelledby={`${titleId} ${badgeId}`} className="flex flex-col gap-3">
      <CardHeader mode={mode} view={view} ids={{ title: titleId, badge: badgeId }} onRecheck={actions?.recheck ?? null} text={text} />
      <CardBody mode={mode} view={view} models={capabilities.models} download={download} removedNote={removedNote} actions={actions} text={text} />
      <ul data-testid="mgwf.workflow.list" className="flex flex-col gap-2">
        {view.items.map((item) => (
          <WorkflowItem key={item.workflow.id} item={item} mode={mode} actions={actions ? actions.item(item.workflow) : null} />
        ))}
      </ul>
    </SettingsCard>
  )
}

function CardHeader({
  mode,
  view,
  ids,
  onRecheck,
  text,
}: {
  mode: WorkflowMode
  view: CardView
  ids: { title: string; badge: string }
  onRecheck: (() => void) | null
  text: MgwfText
}) {
  return (
    <div data-testid="mgwf.row.header" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h3 id={ids.title} data-testid="mgwf.row.title" className="text-[14px] font-semibold text-ink">
        {text.mode(mode)}
      </h3>
      <Badge id={ids.badge} data-testid="mgwf.row.readiness" className="max-w-full whitespace-normal leading-snug [overflow-wrap:anywhere]">
        {readinessText(view.header.readiness, text)}
      </Badge>
      {view.header.recheck && onRecheck && (
        <Button data-testid="mgwf.row.recheck" size="sm" variant="outline" onClick={onRecheck} aria-label={`${text.t('mgwf.action.recheck')}: ${text.mode(mode)}`}>
          {text.t('mgwf.action.recheck')}
        </Button>
      )}
    </div>
  )
}

function CardBody({
  mode,
  view,
  models,
  download,
  removedNote,
  actions,
  text,
}: {
  mode: WorkflowMode
  view: CardView
  models: ModeCapabilities['models']
  download: DownloadSet | null
  removedNote: string | null
  actions: RowActions | null
  text: MgwfText
}) {
  const parts = [
    ...missingParts(view.body, models, text),
    ...modelParts(mode, models, download, actions, text),
    ...(removedNote ? [<RemovedNote key="removed" note={removedNote} />] : []),
  ]
  if (parts.length === 0) return null
  return <div className="flex flex-col gap-2">{parts}</div>
}

/** The card view's body parts. On the manual route the files to put in by hand stand in for the first missing file
 *  list, so each file is listed once (owner decision MGWF-R18-SF-3). */
function missingParts(body: readonly CardBodyPart[], models: ModeCapabilities['models'], text: MgwfText): ReactNode[] {
  const manual = models.route === 'manual'
  const firstFiles = body.find((part) => part.part === 'missing_models')
  const keys = partKeys(body)
  const parts = body.map((part) => {
    const key = keys.get(part)
    if (part.part === 'waiting_version') return <WaitingVersion key={key} version={part.version} text={text} />
    if (part.part === 'missing_nodes') return <MissingNodes key={key} nodes={part.nodes} />
    return (
      <div key={key} data-testid="mgwf.row.missing_models" className="text-[12px] text-ink">
        {manual && part === firstFiles ? <ManualList models={models} text={text} /> : <FileList files={part.files} text={text} />}
      </div>
    )
  })
  return manual && !firstFiles ? [...parts, <ManualList key="manual" models={models} text={text} />] : parts
}

/** A stable key per body part from what it lists, numbered when two parts list the same. */
function partKeys(body: readonly CardBodyPart[]): Map<CardBodyPart, string> {
  const seen = new Map<string, number>()
  const keys = new Map<CardBodyPart, string>()
  for (const part of body) {
    const content = part.part === 'waiting_version' ? String(part.version) : part.part === 'missing_nodes' ? part.nodes.join(',') : part.files.map((file) => `${file.folderKind}/${file.name}`).join(',')
    const base = `${part.part}:${content}`
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    keys.set(part, `${base}#${count}`)
  }
  return keys
}

function modelParts(mode: WorkflowMode, models: ModeCapabilities['models'], download: DownloadSet | null, actions: RowActions | null, text: MgwfText): ReactNode[] {
  const done = download?.state === 'done'
  const downloading = download !== null && !done
  const offerDownload = actions !== null && models.route === 'download' && !downloading
  const offerRemoval = actions !== null && models.removable && !downloading
  return [
    ...(offerDownload || offerRemoval
      ? [<ModelButtons key="buttons" mode={mode} offerDownload={offerDownload} offerRemoval={offerRemoval} actions={actions} text={text} />]
      : []),
    ...(download && downloading ? [<DownloadLines key="lines" mode={mode} set={download} mayWrite={actions !== null} />] : []),
    ...(done ? [<DownloadDone key="done" mode={mode} text={text} />] : []),
  ]
}

function WaitingVersion({ version, text }: { version: number; text: MgwfText }) {
  return (
    <p data-testid="mgwf.row.waiting_version" className="text-[12px] text-muted">
      {text.t('mgwf.row.waiting_version', { new: version })}
    </p>
  )
}

function MissingNodes({ nodes }: { nodes: readonly string[] }) {
  return (
    <ul data-testid="mgwf.row.missing_nodes" className="text-[12px] text-ink [overflow-wrap:anywhere]">
      {nodes.map((node) => (
        <li key={node}>{node}</li>
      ))}
    </ul>
  )
}

function FileList({ files, text }: { files: readonly MissingFile[]; text: MgwfText }) {
  return (
    <ul className="[overflow-wrap:anywhere]">
      {files.map((file) => (
        <li key={`${file.folderKind}/${file.name}`}>{text.t('mgwf.manual.file', { name: file.name, folder: file.folderKind })}</li>
      ))}
    </ul>
  )
}

function ManualList({ models, text }: { models: ModeCapabilities['models']; text: MgwfText }) {
  const reason = models.manualReason === 'imported' ? 'mgwf.manual.reason_imported' : 'mgwf.manual.reason_remote'
  return (
    <div data-testid="mgwf.row.manual_list" className="text-[12px] text-ink">
      <p className="font-medium">{text.t('mgwf.manual.title')}</p>
      <p className="text-muted">{text.t(reason)}</p>
      <ul className="[overflow-wrap:anywhere]">
        {models.manualFiles.map((file) => (
          <ManualFileLine key={`${file.folderKind}/${file.name}`} file={file} text={text} />
        ))}
      </ul>
    </div>
  )
}

function ManualFileLine({ file, text }: { file: ManualFile; text: MgwfText }) {
  return (
    <li data-testid="mgwf.row.manual_file">
      {text.t('mgwf.manual.file', { name: file.name, folder: file.folderKind })} {file.source && <span className="text-muted">{file.source}</span>}
    </li>
  )
}

function ModelButtons({
  mode,
  offerDownload,
  offerRemoval,
  actions,
  text,
}: {
  mode: WorkflowMode
  offerDownload: boolean
  offerRemoval: boolean
  actions: RowActions
  text: MgwfText
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {offerDownload && (
        <Button data-testid="mgwf.row.models_download" size="sm" onClick={actions.download} aria-label={`${text.t('mgwf.models.download')}: ${text.mode(mode)}`}>
          {text.t('mgwf.models.download')}
        </Button>
      )}
      {offerRemoval && (
        <Button data-testid="mgwf.row.models_remove" size="sm" variant="outline" onClick={actions.removeModels} aria-label={`${text.t('mgwf.models.remove')}: ${text.mode(mode)}`}>
          {text.t('mgwf.models.remove')}
        </Button>
      )}
    </div>
  )
}

function DownloadDone({ mode, text }: { mode: WorkflowMode; text: MgwfText }) {
  return (
    <p data-testid="mgwf.row.download_done" className="text-[12px] text-ink">
      {text.t('mgwf.download.done', { mode: text.mode(mode) })}
    </p>
  )
}

function RemovedNote({ note }: { note: string }) {
  return (
    <p data-testid="mgwf.remove.result" className="text-[12px] text-ink">
      {note}
    </p>
  )
}
