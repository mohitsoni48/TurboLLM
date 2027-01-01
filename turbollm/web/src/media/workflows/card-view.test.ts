// mgwf_card_view over the planned pure card-view.ts (plan R18.3, MGWF-C-112): what one mode card shows and where. One
// header badge with the readiness of the workflow in effect, Check again only for a viewer who may write, a body of the
// waiting version and the active workflow's missing nodes and files (never the state text), and per workflow its
// version once, its Default and Active badges, and its own readiness only when it is not active and not ready.
// Every case of the vector file is checked; the vector's snake_case readiness is the contract's camelCase one.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ModeCapabilities, Readiness, WorkflowCapability } from '../../test/mgwf-spec'
import { defaultWorkflow, MGWF_FIXTURES } from '../../test/mgwf-spec'

interface VectorReadiness {
  state: Readiness['state']
  missing_models: { name: string; folder_kind: string }[]
  missing_nodes: string[]
  reason: string | null
}

interface VectorWorkflow {
  id: string
  kind: 'default' | 'imported'
  name: string
  version: number
  readiness: VectorReadiness
  waiting: { version: number; readiness: VectorReadiness } | null
}

interface VectorFile {
  name: string
  folder_kind: string
}

type VectorBodyPart = { part: 'waiting_version'; version: number } | { part: 'missing_nodes'; nodes: string[] } | { part: 'missing_models'; files: VectorFile[] }

interface CardViewCase {
  id: string
  note: string
  input: { may_write: boolean; mode: { active: string; workflows: VectorWorkflow[] } }
  expect: {
    header: { badge: Readiness['state']; recheck: boolean }
    body: VectorBodyPart[]
    items: { name: string; version: number; badges: ('default' | 'active')[]; readiness: Readiness['state'] | null }[]
  }
}

/** The plan's `CardView` (R18.3); readiness may be given as a state or as the whole readiness. */
type ShownReadiness = Readiness | Readiness['state']
interface CardView {
  header: { readiness: ShownReadiness; recheck: boolean }
  body: ({ part: 'waiting_version'; version: number } | { part: 'missing_nodes'; nodes: string[] } | { part: 'missing_models'; files: { name: string; folderKind: string }[] })[]
  items: { workflow: WorkflowCapability; badges: ('default' | 'active')[]; readiness: ShownReadiness | null }[]
}
type CardViewFunction = (mode: ModeCapabilities, mayWrite: boolean) => CardView

const VECTORS = JSON.parse(readFileSync(join(MGWF_FIXTURES, '..', 'vectors', 'mgwf_card_view.json'), 'utf8')) as { cases: CardViewCase[] }

/** The planned module by path, so its absence fails each case with its path rather than the whole file at import. */
async function loadCardView(): Promise<CardViewFunction> {
  const path = './card-view'
  const module = (await import(/* @vite-ignore */ path)) as { cardView?: CardViewFunction }
  expect(typeof module.cardView, 'web/src/media/workflows/card-view.ts exports cardView').toBe('function')
  return module.cardView as CardViewFunction
}

function readinessOf(vector: VectorReadiness): Readiness {
  return {
    state: vector.state,
    missingModels: vector.missing_models.map((file) => ({ name: file.name, folderKind: file.folder_kind })),
    missingNodes: [...vector.missing_nodes],
    reason: vector.reason,
  }
}

function modeOf(input: CardViewCase['input']['mode']): ModeCapabilities {
  const workflows = input.workflows.map((vector): WorkflowCapability => {
    const shape = defaultWorkflow('text_to_image')
    const waiting = vector.waiting ? { version: vector.waiting.version, readiness: readinessOf(vector.waiting.readiness) } : null
    return { ...shape, id: vector.id, kind: vector.kind, name: vector.name, version: vector.version, readiness: readinessOf(vector.readiness), waiting }
  })
  return { active: input.active, workflows, models: { route: null, manualReason: null, manualFiles: [], download: null, removable: false } }
}

const stateOf = (readiness: ShownReadiness | null): Readiness['state'] | null => (readiness === null || typeof readiness === 'string' ? readiness : readiness.state)

function asVector(view: CardView): CardViewCase['expect'] {
  return {
    header: { badge: stateOf(view.header.readiness) as Readiness['state'], recheck: view.header.recheck },
    body: view.body.map((part): VectorBodyPart => {
      if (part.part !== 'missing_models') return part
      return { part: 'missing_models', files: part.files.map((file) => ({ name: file.name, folder_kind: file.folderKind })) }
    }),
    items: view.items.map((item) => ({ name: item.workflow.name, version: item.workflow.version, badges: item.badges, readiness: stateOf(item.readiness) })),
  }
}

describe('mgwf_card_view', () => {
  for (const vector of VECTORS.cases) {
    const ids = vector.note.match(/MGWF-C-\d{3}\.\d+/g) ?? ['MGWF-C-112']
    it(`${[...new Set([...ids, 'MGWF-C-112'])].join(' ')} vector:mgwf_card_view/${vector.id} ${vector.note.replace(/^(MGWF-C-[\d.]+,? )+/, '')}`, async () => {
      const cardView = await loadCardView()
      expect(asVector(cardView(modeOf(vector.input.mode), vector.input.may_write))).toEqual(vector.expect)
    })
  }
})
