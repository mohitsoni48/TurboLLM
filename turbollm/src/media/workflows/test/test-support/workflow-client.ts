// The workflow calls of the contract client (checks.md, Harness: "workflow calls"), on the routes of the seam plan
// (docs/dexter/media-generation-workflows-web-typescript-plan.md, section 6). Each runs as a chosen credential: the
// owner on loopback, a remote-access credential through the ingress, or a Turbo Link token through the façade.
//
// Assumed wire shapes the plan does not spell out field by field (the implementer binds to these):
// - a refusal is `{ error: { code, category?, reason?, params?, capability? } }` (the parent's refusal body, plus
//   `params` for the `mgwf.` message placeholders);
// - `POST /imports` answers `{ importId, name, nodes, proposals: Record<mode, Mapping>, ranges, readiness }`;
// - `POST /imports/:importId/save` takes `{ mode, name, mapping, ranges?, frames?, multiple? }` and answers the record
//   `{ id, kind, mode, name, version, mapping, readiness }`; a refused save answers 400 with `error.problems`, a list of
//   `{ code, params }` (every problem, MGWF-C-044.5);
// - `GET /models/:mode/offer` answers `{ key, files: [{ name, folderKind, bytes, source, licence }], total, free,
//   destination }`; `POST /models/:mode/downloads {key}` answers `{ started: [names] }` or a refusal with code
//   `mgwf.download.insufficient_disk` and params `{ need, free }`;
// - `GET /models/:mode/removal` answers `{ files: [{ name, folderKind, bytes, path, sharedWith: [mode] }], total }`;
//   `POST /models/:mode/removal` answers `{ deleted: [paths], freed }`.
import type { CallResult } from '../../../test/test-support/contract-client'
import type { Mapping, Mode } from './mgwf-spec'

/** Sends one call to `/api/v1<path>` (or the façade's `/api/link/v1<path>`) as one credential. */
export type Send = <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => Promise<CallResult<T>>

const BASE = '/media-generation/workflows'

export interface ImportAnswer {
  importId: string
  name: string
  nodes: Record<string, { type: string; title: string | null; inputs: string[] }> | unknown
  proposals: Record<Mode, Mapping>
  ranges: Record<string, unknown>
  readiness: Readiness
}

export interface Readiness {
  state: 'ready' | 'models_missing' | 'nodes_missing' | 'invalid' | 'not_checked'
  missingModels: { name: string; folderKind: string }[]
  missingNodes: string[]
  reason: string | null
}

export interface WorkflowRecordAnswer {
  id: string
  kind: 'default' | 'imported'
  mode: Mode
  name: string
  version: number
  mapping: Mapping
  readiness: Readiness
}

export interface SaveBody {
  mode: Mode
  name: string
  mapping: Mapping
  ranges?: Record<string, { min?: number; max?: number; default?: number }>
  frames?: { fps?: number; rule?: { multiple: number; offset: number } }
  multiple?: number
}

export interface WorkflowCapabilitiesAnswer {
  host: string | null
  modes: Record<Mode, ModeCapabilitiesAnswer>
}

export interface ModeCapabilitiesAnswer {
  active: string
  workflows: WorkflowCapabilityAnswer[]
  models: Record<string, unknown>
}

export interface WorkflowCapabilityAnswer {
  id: string
  kind: 'default' | 'imported'
  name: string
  version: number
  readiness: Readiness
  fields: Record<string, { supported: boolean; min?: number; max?: number; default?: number | null; multiple?: number }>
  presets: { name: 'square' | 'portrait' | 'landscape'; width: number; height: number; default: boolean }[] | null
  frames: { fps: number; rule: { multiple: number; offset: number } } | null
  waiting: { version: number; readiness: Readiness } | null
}

export interface OfferAnswer {
  key: string
  files: { name: string; folderKind: string; bytes: number; source: string; licence: string }[]
  total: number
  free: number
  destination: string
}

export interface RemovalOfferAnswer {
  files: { name: string; folderKind: string; bytes: number; path: string; sharedWith: Mode[] }[]
  total: number
}

/** The workflow routes as one credential. */
export class WorkflowClient {
  constructor(readonly send: Send) {}

  capabilities(): Promise<CallResult<WorkflowCapabilitiesAnswer>> {
    return this.send('GET', `${BASE}/capabilities`)
  }

  recheck(): Promise<CallResult> {
    return this.send('POST', `${BASE}/recheck`)
  }

  /** Imports a file's bytes under a file name (`fox portrait.json`). */
  importFile(bytes: Uint8Array, fileName: string): Promise<CallResult<ImportAnswer>> {
    const form = new FormData()
    form.set('file', new Blob([Buffer.from(bytes)], { type: 'application/json' }), fileName)
    return this.send('POST', `${BASE}/imports`, form)
  }

  saveImport(importId: string, body: SaveBody): Promise<CallResult<WorkflowRecordAnswer>> {
    return this.send('POST', `${BASE}/imports/${encodeURIComponent(importId)}/save`, body)
  }

  /** Imports a file and saves it with the proposal for `mode` (or the given mapping and ranges). */
  async importAndSave(
    bytes: Uint8Array,
    fileName: string,
    body: Omit<SaveBody, 'mapping'> & { mapping?: Mapping },
  ): Promise<CallResult<WorkflowRecordAnswer>> {
    const imported = await this.importFile(bytes, fileName)
    if (imported.status >= 300) return imported as unknown as CallResult<WorkflowRecordAnswer>
    const mapping = body.mapping ?? imported.body.proposals[body.mode]
    return this.saveImport(imported.body.importId, { ...body, mapping })
  }

  edit(workflowId: string, body: Record<string, unknown>): Promise<CallResult<WorkflowRecordAnswer>> {
    return this.send('PATCH', `${BASE}/workflows/${encodeURIComponent(workflowId)}`, body)
  }

  editable(workflowId: string): Promise<CallResult> {
    return this.send('GET', `${BASE}/workflows/${encodeURIComponent(workflowId)}/editable`)
  }

  replaceFile(workflowId: string, bytes: Uint8Array, fileName: string): Promise<CallResult> {
    const form = new FormData()
    form.set('file', new Blob([Buffer.from(bytes)], { type: 'application/json' }), fileName)
    return this.send('POST', `${BASE}/workflows/${encodeURIComponent(workflowId)}/replacement`, form)
  }

  delete(workflowId: string): Promise<CallResult> {
    return this.send('DELETE', `${BASE}/workflows/${encodeURIComponent(workflowId)}`)
  }

  chooseActive(mode: Mode, workflowId: string): Promise<CallResult> {
    return this.send('PUT', `${BASE}/active/${mode}`, { workflowId })
  }

  downloadOffer(mode: Mode): Promise<CallResult<OfferAnswer>> {
    return this.send('GET', `${BASE}/models/${mode}/offer`)
  }

  downloadAccept(mode: Mode, key: string): Promise<CallResult<{ started: string[] }>> {
    return this.send('POST', `${BASE}/models/${mode}/downloads`, { key })
  }

  downloadAction(mode: Mode, action: 'pause' | 'resume' | 'cancel' | 'retry'): Promise<CallResult> {
    return this.send('POST', `${BASE}/models/${mode}/downloads/${action}`)
  }

  removeOffer(mode: Mode): Promise<CallResult<RemovalOfferAnswer>> {
    return this.send('GET', `${BASE}/models/${mode}/removal`)
  }

  removeAccept(mode: Mode): Promise<CallResult<{ deleted: string[]; freed: number }>> {
    return this.send('POST', `${BASE}/models/${mode}/removal`)
  }
}

/** The error code of a refusal (`mgwf.import.error.not_json`), or null for a success. */
export function refusalCode(answer: CallResult<unknown>): string | null {
  if (answer.status < 300) return null
  const error = (answer.body as { error?: { code?: string } }).error
  return error?.code ?? `status ${answer.status}`
}

/** A capability read's workflow by ID, failing with the listed IDs. */
export function workflowIn(read: WorkflowCapabilitiesAnswer, mode: Mode, id: string): WorkflowCapabilityAnswer {
  const found = read.modes[mode]?.workflows.find((w) => w.id === id)
  if (!found) throw new Error(`no workflow ${id} in ${mode}: ${JSON.stringify(read.modes[mode]?.workflows.map((w) => w.id))}`)
  return found
}
