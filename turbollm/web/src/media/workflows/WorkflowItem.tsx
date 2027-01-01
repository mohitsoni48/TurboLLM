// One selectable workflow of a mode card (MGWF-C-003.1, MGWF-C-040, MGWF-C-047, MGWF-C-048, MGWF-C-050, MGWF-C-074): its
// name, its version once as `string:mgwf.row.version`, its Default and Active badges, its own readiness only when the
// card view gives one (not active and not ready), Use for {mode}, and for an imported workflow Edit, Replace file and
// Delete. Its missing files are listed once, in the card body, never on the item (owner decision MGWF-R18-SF-3).
import type { WorkflowMode } from '@contract/media-workflows'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import type { CardItem } from './card-view'
import { type MgwfText, useMgwfText } from './mgwf-text'
import { readinessText } from './readiness-text'
import { versionLabel } from './version-label'

export interface ItemActions {
  choose(): void
  edit(): void
  replace(): void
  remove(): void
}

export function WorkflowItem({ item, mode, actions }: { item: CardItem; mode: WorkflowMode; actions: ItemActions | null }) {
  const text = useMgwfText()
  const { workflow, badges, readiness } = item
  return (
    <li data-testid="mgwf.workflow.item" data-workflow-id={workflow.id} data-workflow-kind={workflow.kind} className="rounded-md border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span data-testid="mgwf.workflow.name" className="font-medium text-ink">
          {workflow.name}
        </span>
        <span data-testid="mgwf.workflow.version" className="text-muted">
          {versionLabel(workflow.version, text)}
        </span>
        {badges.includes('default') && <Badge data-testid="mgwf.workflow.default_badge">{text.t('mgwf.row.default_badge')}</Badge>}
        {badges.includes('active') && (
          <Badge data-testid="mgwf.workflow.active_badge" variant="accent">
            {text.t('mgwf.row.active_badge')}
          </Badge>
        )}
        {readiness && (
          <span data-testid="mgwf.workflow.readiness" className="text-muted">
            {readinessText(readiness, text)}
          </span>
        )}
        {actions && <ItemButtons text={text} mode={mode} active={badges.includes('active')} imported={workflow.kind === 'imported'} actions={actions} name={workflow.name} />}
      </div>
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
