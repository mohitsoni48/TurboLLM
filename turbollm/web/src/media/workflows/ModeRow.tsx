// One mode row of the Workflows section (MGWF-C-001-005, MGWF-C-010, MGWF-C-011, MGWF-C-020-031): the active workflow
// and its readiness (part of the row's accessible name), the Default badge, the previous version still in use, Check
// again, Download models or the files to put in by hand, the download set, Remove downloaded models, and the workflows.
import type { DownloadSet, ModeCapabilities, Readiness, WorkflowCapability, WorkflowMode } from '@contract/media-workflows'
import { useId } from 'react'
import { Button } from '../../components/ui/button'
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
  const labelId = useId()
  const active = capabilities.workflows.find((w) => w.id === capabilities.active) ?? capabilities.workflows[0]
  const defaultWorkflow = capabilities.workflows.find((w) => w.kind === 'default')
  const readiness = readinessText(active.readiness, text)
  const done = download?.state === 'done'
  return (
    <fieldset data-testid={`mgwf.row.${mode}`} aria-labelledby={labelId} className="m-0 min-w-0 rounded-lg border border-border bg-panel p-4">
      <h3 id={labelId} className="text-[14px] font-semibold text-ink">
        {text.mode(mode)} <span data-testid="mgwf.row.readiness" className="ml-2 text-[12px] font-normal text-muted">{readiness}</span>
      </h3>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-ink">
        <span data-testid="mgwf.row.active">{text.t('mgwf.row.active', { name: active.name, version: active.version })}</span>
        {active.kind === 'default' && (
          <span data-testid="mgwf.row.default_badge" className="rounded bg-panel-2 px-1.5 text-[11px] text-muted">
            {text.t('mgwf.row.default_badge')}
          </span>
        )}
      </p>
      {defaultWorkflow && <DefaultState workflow={defaultWorkflow} text={text} />}
      <ModelControls mode={mode} capabilities={capabilities} download={download} actions={actions} text={text} />
      {download && !done && <DownloadLines mode={mode} set={download} mayWrite={actions !== null} />}
      {done && (
        <p data-testid="mgwf.row.download_done" className="mt-2 text-[12px] text-ink">
          {text.t('mgwf.download.done', { mode: text.mode(mode) })}
        </p>
      )}
      {removedNote && (
        <p data-testid="mgwf.remove.result" className="mt-2 text-[12px] text-ink">
          {removedNote}
        </p>
      )}
      <ul className="mt-3 flex flex-col gap-2">
        {capabilities.workflows.map((workflow) => (
          <WorkflowItem key={workflow.id} workflow={workflow} mode={mode} active={workflow.id === capabilities.active} actions={actions ? actions.item(workflow) : null} />
        ))}
      </ul>
    </fieldset>
  )
}

/** The default's missing files, and the version still in use while a newer one waits for its models (MGWF-C-005.2). */
function DefaultState({ workflow, text }: { workflow: WorkflowCapability; text: MgwfText }) {
  const waiting = workflow.waiting
  return (
    <>
      {waiting && (
        <p data-testid="mgwf.row.previous_version" className="mt-1 text-[12px] text-muted">
          {text.t('mgwf.row.previous_version', { previous: workflow.version, new: waiting.version })}
        </p>
      )}
      {waiting && <MissingFiles readiness={waiting.readiness} text={text} />}
      {!waiting && <MissingFiles readiness={workflow.readiness} text={text} />}
    </>
  )
}

function MissingFiles({ readiness, text }: { readiness: Readiness; text: MgwfText }) {
  if (readiness.state !== 'models_missing') return null
  return (
    <div className="mt-1 text-[12px] text-muted">
      <p>{readinessText(readiness, text)}</p>
      <ul>
        {readiness.missingModels.map((file) => (
          <li key={`${file.folderKind}/${file.name}`}>{text.t('mgwf.manual.file', { name: file.name, folder: file.folderKind })}</li>
        ))}
      </ul>
    </div>
  )
}

function ModelControls({ mode, capabilities, download, actions, text }: { mode: WorkflowMode; capabilities: ModeCapabilities; download: DownloadSet | null; actions: RowActions | null; text: MgwfText }) {
  const models = capabilities.models
  const downloading = download !== null && download.state !== 'done'
  return (
    <>
      {actions && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button data-testid="mgwf.row.recheck" size="sm" variant="outline" onClick={actions.recheck} aria-label={`${text.t('mgwf.action.recheck')}: ${text.mode(mode)}`}>
            {text.t('mgwf.action.recheck')}
          </Button>
          {models.route === 'download' && !downloading && (
            <Button data-testid="mgwf.row.models_download" size="sm" onClick={actions.download} aria-label={`${text.t('mgwf.models.download')}: ${text.mode(mode)}`}>
              {text.t('mgwf.models.download')}
            </Button>
          )}
          {models.removable && !downloading && (
            <Button data-testid="mgwf.row.models_remove" size="sm" variant="outline" onClick={actions.removeModels} aria-label={`${text.t('mgwf.models.remove')}: ${text.mode(mode)}`}>
              {text.t('mgwf.models.remove')}
            </Button>
          )}
        </div>
      )}
      {models.route === 'manual' && <ManualList models={models} text={text} />}
    </>
  )
}

function ManualList({ models, text }: { models: ModeCapabilities['models']; text: MgwfText }) {
  const reason = models.manualReason === 'imported' ? 'mgwf.manual.reason_imported' : 'mgwf.manual.reason_remote'
  return (
    <div data-testid="mgwf.row.manual_list" className="mt-2 text-[12px] text-ink">
      <p className="font-medium">{text.t('mgwf.manual.title')}</p>
      <p className="text-muted">{text.t(reason)}</p>
      <ul>
        {models.manualFiles.map((file) => (
          <li key={`${file.folderKind}/${file.name}`} data-testid="mgwf.row.manual_file">
            {text.t('mgwf.manual.file', { name: file.name, folder: file.folderKind })} {file.source && <span className="text-muted">{file.source}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}
