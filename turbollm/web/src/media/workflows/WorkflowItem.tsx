// One selectable workflow of a mode row (MGWF-C-003.1, MGWF-C-040, MGWF-C-047, MGWF-C-048, MGWF-C-050): name, version
// and readiness, Use for {mode}, and for an imported workflow Edit, Replace file and Delete; its missing model files
// when it reads models_missing, which TurboLLM never downloads for an imported workflow (MGWF-C-030).
import type { WorkflowCapability, WorkflowMode } from '@contract/media-workflows'
import { Button } from '../../components/ui/button'
import { type MgwfText, useMgwfText } from './mgwf-text'
import { readinessText } from './readiness-text'

export interface ItemActions {
  choose(): void
  edit(): void
  replace(): void
  remove(): void
}

export function WorkflowItem({
  workflow,
  mode,
  active,
  actions,
}: {
  workflow: WorkflowCapability
  mode: WorkflowMode
  active: boolean
  actions: ItemActions | null
}) {
  const text = useMgwfText()
  const imported = workflow.kind === 'imported'
  return (
    <li data-testid="mgwf.workflow.item" data-workflow-id={workflow.id} data-workflow-kind={workflow.kind} className="rounded-md border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span data-testid="mgwf.workflow.name" className="font-medium text-ink">
          {workflow.name}
        </span>
        <span data-testid="mgwf.workflow.version" className="text-muted">
          {workflow.version}
        </span>
        <span data-testid="mgwf.workflow.readiness" className="text-muted">
          {readinessText(workflow.readiness, text)}
        </span>
        {actions && <ItemButtons text={text} mode={mode} active={active} imported={imported} actions={actions} name={workflow.name} />}
      </div>
      {imported && workflow.readiness.state === 'models_missing' && <ImportedManualList workflow={workflow} text={text} />}
    </li>
  )
}

function ItemButtons({ text, mode, active, imported, actions, name }: { text: MgwfText; mode: WorkflowMode; active: boolean; imported: boolean; actions: ItemActions; name: string }) {
  return (
    <span className="ml-auto flex flex-wrap gap-1.5">
      {!active && (
        <Button data-testid="mgwf.workflow.choose_active" size="sm" variant="outline" onClick={actions.choose} aria-label={`${text.t('mgwf.row.choose_active', { mode: text.mode(mode) })}: ${name}`}>
          {text.t('mgwf.row.choose_active', { mode: text.mode(mode) })}
        </Button>
      )}
      {imported && (
        <>
          <Button data-testid="mgwf.workflow.edit" size="sm" variant="outline" onClick={actions.edit} aria-label={`${text.t('mgwf.edit')}: ${name}`}>
            {text.t('mgwf.edit')}
          </Button>
          <Button data-testid="mgwf.workflow.reimport" size="sm" variant="outline" onClick={actions.replace} aria-label={`${text.t('mgwf.reimport')}: ${name}`}>
            {text.t('mgwf.reimport')}
          </Button>
          <Button data-testid="mgwf.workflow.delete" size="sm" variant="outline" onClick={actions.remove} aria-label={`${text.t('mgwf.delete')}: ${name}`}>
            {text.t('mgwf.delete')}
          </Button>
        </>
      )}
    </span>
  )
}

function ImportedManualList({ workflow, text }: { workflow: WorkflowCapability; text: MgwfText }) {
  return (
    <div data-testid="mgwf.row.manual_list" className="mt-1.5 text-[12px] text-ink">
      <p className="font-medium">{text.t('mgwf.manual.title')}</p>
      <p className="text-muted">{text.t('mgwf.manual.reason_imported')}</p>
      <ul>
        {workflow.readiness.missingModels.map((file) => (
          <li key={`${file.folderKind}/${file.name}`} data-testid="mgwf.row.manual_file">
            {text.t('mgwf.manual.file', { name: file.name, folder: file.folderKind })}
          </li>
        ))}
      </ul>
    </div>
  )
}
