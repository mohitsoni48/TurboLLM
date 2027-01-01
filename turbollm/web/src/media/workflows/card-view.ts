// What one mode card of the Workflows section shows, and where (MGWF-C-074, MGWF-C-112): the TypeScript twin of
// tools/reference/mgwf_card_view.py. The header carries the one readiness of the card, that of the active workflow's
// version in effect, and Check again where the viewer may write. The body lists only what that state needs, never the
// state again: each waiting default version with the files it still needs, then the active workflow's missing node
// types and files unless it is that waiting default. Each item carries its badges, and its own readiness only when it
// is not the active workflow and not ready.
import type { ModeCapabilities, Readiness, WorkflowCapability } from '@contract/media-workflows'

export type WorkflowBadge = 'default' | 'active'

export type MissingFile = Readiness['missingModels'][number]

export type CardBodyPart = { part: 'waiting_version'; version: number } | { part: 'missing_nodes'; nodes: string[] } | { part: 'missing_models'; files: MissingFile[] }

export interface CardItem {
  workflow: WorkflowCapability
  badges: WorkflowBadge[]
  readiness: Readiness | null
}

export interface CardView {
  header: { readiness: Readiness; recheck: boolean }
  body: CardBodyPart[]
  items: CardItem[]
}

export function cardView(mode: ModeCapabilities, mayWrite: boolean): CardView {
  const active = activeWorkflow(mode)
  return {
    header: { readiness: active.readiness, recheck: mayWrite },
    body: bodyParts(mode.workflows, active),
    items: mode.workflows.map((workflow) => cardItem(workflow, workflow.id === active.id)),
  }
}

function activeWorkflow(mode: ModeCapabilities): WorkflowCapability {
  const matching = mode.workflows.filter((workflow) => workflow.id === mode.active)
  if (matching.length !== 1) throw new Error(`the active workflow ${mode.active} is not exactly one of the mode's workflows`)
  return matching[0]
}

function bodyParts(workflows: readonly WorkflowCapability[], active: WorkflowCapability): CardBodyPart[] {
  const waitingParts = workflows.flatMap((workflow): CardBodyPart[] =>
    workflow.waiting ? [{ part: 'waiting_version', version: workflow.waiting.version }, ...missingParts(workflow.waiting.readiness)] : [],
  )
  return active.waiting ? waitingParts : [...waitingParts, ...missingParts(active.readiness)]
}

function missingParts(readiness: Readiness): CardBodyPart[] {
  const parts: CardBodyPart[] = []
  if (readiness.state === 'nodes_missing') parts.push({ part: 'missing_nodes', nodes: [...readiness.missingNodes] })
  const lacksFiles = readiness.state === 'nodes_missing' || readiness.state === 'models_missing'
  if (lacksFiles && readiness.missingModels.length > 0) parts.push({ part: 'missing_models', files: readiness.missingModels.map((file) => ({ ...file })) })
  return parts
}

function cardItem(workflow: WorkflowCapability, isActive: boolean): CardItem {
  const badges: WorkflowBadge[] = [...(workflow.kind === 'default' ? (['default'] as const) : []), ...(isActive ? (['active'] as const) : [])]
  const showsReadiness = !isActive && workflow.readiness.state !== 'ready'
  return { workflow, badges, readiness: showsReadiness ? workflow.readiness : null }
}
