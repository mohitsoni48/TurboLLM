// Importing, saving, editing, replacing and deleting imported workflows (MGWF-C-040-049, MGWF-C-109): every file is
// checked before it is staged, every save checked against the name rule, the per-mode limit, the mapping rules and
// the range bounds with every problem listed, and each saved change stored whole as the next version.
import { randomUUID } from 'node:crypto'
import { isMode, type Mode } from '../domain/values'
import type { Graph, Target } from './domain/graph'
import { checkImportFile } from './domain/import-file'
import { checkImportName, checkRename, prefillName } from './domain/import-name'
import { checkMapping } from './domain/mapping-check'
import type { Readiness } from './domain/readiness'
import { type EnteredSettings, fullMapping, settleFields, type WorkflowRecord } from './domain/workflow-record'
import type { WorkflowField } from './domain/values'
import type { ImportStaging } from './import-staging'
import { mappingProblems, nodesOf, rangeProblem, type Problem, staged } from './workflow-answers'
import type { WorkflowCatalog } from './workflow-catalog'

export type Refused = { ok: false; status: 400 | 403 | 404 | 409 | 507; code: string; params?: Record<string, unknown>; problems?: Problem[] }
export type Answered<T> = { ok: true; body: T } | Refused

export interface SaveBody extends EnteredSettings {
  mode?: unknown
  name?: unknown
  mapping?: Partial<Record<WorkflowField, Target[]>>
}

export interface EditBody extends EnteredSettings {
  name?: unknown
  mapping?: Partial<Record<WorkflowField, Target[]>>
  replacementId?: unknown
}

export class WorkflowEditing {
  constructor(
    private readonly catalog: WorkflowCatalog,
    private readonly staging: ImportStaging,
    private readonly log: (line: string) => void,
  ) {}

  /** Checks a file and stages it for the mapping step, with a fresh listing for its readiness (MGWF-C-049). */
  async importFile(bytes: Uint8Array, fileName: string): Promise<Answered<Record<string, unknown>>> {
    const checked = checkImportFile(bytes)
    if (checked.result === 'refused') {
      this.log(`[workflows] import refused: ${checked.message}`)
      return { ok: false, status: 400, code: checked.message, params: checked.params }
    }
    await this.catalog.listing.recheck()
    const importId = this.staging.stage({ graph: checked.graph, fileName })
    const readiness = this.readinessOfGraph(checked.graph)
    this.log(`[workflows] import staged ${importId}: ${checked.nodes} nodes, readiness ${readiness.state}`)
    return { ok: true, body: { importId, name: prefillName(fileName), ...staged(checked.graph), readiness } }
  }

  saveImport(importId: string, body: SaveBody): Answered<Record<string, unknown>> {
    const file = this.staging.get(importId)
    if (!file) return { ok: false, status: 404, code: 'not_found' }
    if (!isMode(body.mode)) return { ok: false, status: 400, code: 'invalid_input', problems: [{ code: 'mgwf.import.mode', field: 'mode', params: {} }] }
    const mode = body.mode
    const name = typeof body.name === 'string' ? body.name : ''
    const imported = this.catalog.importedOf(mode)
    const nameCheck = checkImportName({ mode, name, namesInMode: this.namesIn(mode, null), importedInMode: imported.length })
    const built = this.build({ id: randomUUID(), mode, name, version: 1, graph: file.graph }, body, nameCheck.result === 'refused' ? [nameProblem(nameCheck)] : [])
    if (!built.ok) return built
    this.catalog.store.save(built.body)
    this.staging.take(importId)
    return this.saved(built.body, 'saved')
  }

  edit(id: string, body: EditBody): Answered<Record<string, unknown>> {
    const current = this.catalog.store.get(id)
    if (!current) return id.startsWith('default.') ? defaultRefusal() : { ok: false, status: 404, code: 'not_found' }
    const replacementId = typeof body.replacementId === 'string' ? body.replacementId : null
    const replacement = replacementId === null ? null : this.staging.get(replacementId)
    if (replacementId !== null && !replacement) return { ok: false, status: 404, code: 'not_found' }
    const name = typeof body.name === 'string' ? body.name : current.name
    const graph = replacement?.graph ?? current.graph
    const built = this.build({ id, mode: current.mode, name, version: current.version + 1, graph }, mergedEdit(current, body), this.renameProblems(current, name))
    if (!built.ok) return built
    this.catalog.store.save(built.body)
    if (replacementId !== null) this.staging.take(replacementId)
    return this.saved(built.body, 'edited')
  }

  /** Stages a replacement file: every current target kept, each missing from the new graph flagged (MGWF-C-047.2). */
  async replaceFile(id: string, bytes: Uint8Array, fileName: string): Promise<Answered<Record<string, unknown>>> {
    const current = this.catalog.store.get(id)
    if (!current) return id.startsWith('default.') ? defaultRefusal() : { ok: false, status: 404, code: 'not_found' }
    const checked = checkImportFile(bytes)
    if (checked.result === 'refused') return { ok: false, status: 400, code: checked.message, params: checked.params }
    await this.catalog.listing.recheck()
    const replacementId = this.staging.stage({ graph: checked.graph, fileName })
    const check = checkMapping({ graph: checked.graph, mode: current.mode, mapping: current.mapping, listing: this.catalog.listing.current() })
    const problems = mappingProblems(check.problems, current.mode).filter((p) => p.code === 'mgwf.mapping.error.missing_target')
    const readiness = this.readinessOfGraph(checked.graph)
    return { ok: true, body: { replacementId, nodes: nodesOf(checked.graph), mapping: current.mapping, problems, readiness } }
  }

  delete(id: string): Answered<Record<string, unknown>> {
    const current = this.catalog.store.get(id)
    if (!current) return id.startsWith('default.') ? defaultRefusal() : { ok: false, status: 404, code: 'not_found' }
    const wasActive = this.catalog.activeId(current.mode) === id
    this.catalog.store.delete(id)
    if (wasActive) this.catalog.chooseActive(current.mode, `default.${current.mode}`)
    this.log(`[workflows] deleted ${id} (${current.mode}, version ${current.version})`)
    this.catalog.publish('workflows')
    return { ok: true, body: { deleted: id } }
  }

  editable(id: string): Answered<Record<string, unknown>> {
    const current = this.catalog.store.get(id)
    if (!current) return id.startsWith('default.') ? defaultRefusal() : { ok: false, status: 404, code: 'not_found' }
    const { graph, ...record } = current
    return { ok: true, body: { ...record, nodes: nodesOf(graph), readiness: this.catalog.readinessOf(current) } }
  }

  private build(identity: Pick<WorkflowRecord, 'id' | 'mode' | 'name' | 'version' | 'graph'>, body: SaveBody, first: Problem[]): Answered<WorkflowRecord> {
    const mapping = fullMapping(body.mapping ?? {})
    const check = checkMapping({ graph: identity.graph, mode: identity.mode, mapping, listing: this.catalog.listing.current() })
    const settled = settleFields('imported', identity.mode, identity.graph, mapping, body)
    const problems = [...first, ...mappingProblems(check.problems, identity.mode), ...(settled.ok ? [] : settled.problems.map(rangeProblem))]
    if (problems.length > 0 || !settled.ok) return { ok: false, status: 400, code: 'invalid_input', problems }
    return { ok: true, body: { ...identity, kind: 'imported', mapping, ...settled.settled, native: null, models: [] } }
  }

  private saved(record: WorkflowRecord, what: string): Answered<Record<string, unknown>> {
    const readiness = this.catalog.readinessOf(record)
    this.log(`[workflows] ${what} ${record.id} (${record.mode}, version ${record.version}, readiness ${readiness.state})`)
    this.catalog.publish('workflows')
    const { graph: _graph, ...rest } = record
    return { ok: true, body: { ...rest, readiness } }
  }

  private renameProblems(current: WorkflowRecord, name: string): Problem[] {
    if (name === current.name) return []
    const rename = checkRename({ mode: current.mode, name, namesInMode: this.namesIn(current.mode, current.id) })
    return rename.result === 'refused' ? [nameProblem(rename)] : []
  }

  private namesIn(mode: Mode, except: string | null): string[] {
    const imported = this.catalog.importedOf(mode).filter((w) => w.record.id !== except)
    return [this.catalog.defaultNow(mode).record.name, ...imported.map((w) => w.record.name)]
  }

  private readinessOfGraph(graph: Graph): Readiness {
    return this.catalog.readinessOf({ graph, models: [] })
  }
}

function nameProblem(refusal: Extract<ReturnType<typeof checkRename>, { result: 'refused' }>): Problem {
  return { code: refusal.message, params: { ...refusal.params } }
}

function defaultRefusal(): Refused {
  return { ok: false, status: 403, code: 'mgwf.default_read_only' }
}

/** An edit's settings: what it changes, the record's current values for the rest. */
function mergedEdit(current: WorkflowRecord, body: EditBody): SaveBody {
  return {
    mapping: body.mapping ?? current.mapping,
    ranges: body.ranges ?? enteredRanges(current),
    frames: body.frames ?? current.frames ?? undefined,
    multiple: body.multiple ?? current.multiple,
  }
}

function enteredRanges(record: WorkflowRecord): EnteredSettings['ranges'] {
  return Object.fromEntries(Object.entries(record.ranges).map(([field, range]) => [field, { min: range.min, max: range.max, ...(range.default === null ? {} : { default: range.default }) }]))
}

