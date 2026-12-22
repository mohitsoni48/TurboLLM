// The workflow calls of the page (media-generation/workflows plan section 6): the capabilities read every client and
// media-generation/chat use, and the Workflows section's writes. Every call carries the page's credential and a
// deadline; a refusal is thrown as an ApiError carrying the daemon's error body.
import type { Readiness, WorkflowCapabilities, WorkflowField, WorkflowMode } from '@contract/media-workflows'
import { ApiError, authHeaders } from './api'

export const WORKFLOWS_URL = '/api/v1/media-generation/workflows'

/** How long a workflow call may take before the page gives up on it. */
const CALL_DEADLINE_MS = 30_000

/** A refused workflow call: the daemon's `error` object, kept whole for its `problems` and `params`. */
export class WorkflowCallError extends ApiError {
  constructor(
    readonly body: { code?: string; params?: Record<string, unknown>; problems?: { code: string; field?: string; params?: Record<string, unknown> }[]; capability?: string },
    status: number,
  ) {
    super(body.code ?? 'http_error', body.code ?? `Request failed with status ${status}.`, status)
  }
}

export function getWorkflowCapabilities(signal: AbortSignal): Promise<WorkflowCapabilities> {
  return workflowCall<WorkflowCapabilities>('GET', '/capabilities', undefined, signal)
}

/** One workflow call under `/api/v1/media-generation/workflows`; `body` is JSON, or a form for a file. */
export async function workflowCall<T>(method: string, path: string, body?: unknown, signal: AbortSignal = AbortSignal.timeout(CALL_DEADLINE_MS)): Promise<T> {
  const isForm = body instanceof FormData
  const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders(), ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}) }
  const init: RequestInit = { method, headers, signal, ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }) }
  const res = await fetch(`${WORKFLOWS_URL}${path}`, init)
  const text = await res.text()
  const data = parsed(text)
  if (!res.ok) throw new WorkflowCallError((data as { error?: WorkflowCallError['body'] } | undefined)?.error ?? {}, res.status)
  return data as T
}

function parsed(text: string): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

export type MappingTargets = Partial<Record<WorkflowField, [string, string][]>>
export type NodeList = Record<string, { type: string; title: string | null; inputs: string[] }>
export type RangeEntry = { min: number; max: number; default: number | null }
export type FrameSettings = { fps: number; rule: { multiple: number; offset: number } }

/** What an import or a replacement answers: the staged file's nodes, mapping and settings to start the step from. */
export interface StagedFile {
  importId?: string
  replacementId?: string
  name?: string
  nodes: NodeList
  proposals?: Record<WorkflowMode, MappingTargets>
  mapping?: MappingTargets
  ranges?: Partial<Record<WorkflowField, RangeEntry>>
  frames?: FrameSettings | null
  problems?: { code: string; field?: string; params?: Record<string, unknown> }[]
  readiness?: Readiness
}

export interface SavedSettings {
  mapping: MappingTargets
  ranges?: Partial<Record<WorkflowField, Partial<RangeEntry>>>
  frames?: { fps?: number }
}

export interface DownloadOffer {
  key: string
  files: { name: string; folderKind: string; bytes: number; source: string; licence: string }[]
  total: number
  free: number | null
  destination: string
}

export interface RemovalOffer {
  files: { name: string; folderKind: string; bytes: number; path: string; sharedWith: WorkflowMode[] }[]
  total: number
}

const fileForm = (file: File) => {
  const form = new FormData()
  form.set('file', file)
  return form
}
const id = (value: string) => encodeURIComponent(value)

export const workflowApi = {
  recheck: () => workflowCall<unknown>('POST', '/recheck'),
  importFile: (file: File) => workflowCall<StagedFile>('POST', '/imports', fileForm(file)),
  saveImport: (importId: string, body: SavedSettings & { mode: WorkflowMode; name: string }) => workflowCall<unknown>('POST', `/imports/${id(importId)}/save`, body),
  editable: (workflowId: string) => workflowCall<StagedFile>('GET', `/workflows/${id(workflowId)}/editable`),
  edit: (workflowId: string, body: SavedSettings & { name?: string; replacementId?: string }) => workflowCall<unknown>('PATCH', `/workflows/${id(workflowId)}`, body),
  replaceFile: (workflowId: string, file: File) => workflowCall<StagedFile>('POST', `/workflows/${id(workflowId)}/replacement`, fileForm(file)),
  remove: (workflowId: string) => workflowCall<unknown>('DELETE', `/workflows/${id(workflowId)}`),
  chooseActive: (mode: WorkflowMode, workflowId: string) => workflowCall<unknown>('PUT', `/active/${mode}`, { workflowId }),
  downloadOffer: (mode: WorkflowMode) => workflowCall<DownloadOffer>('GET', `/models/${mode}/offer`),
  acceptDownload: (mode: WorkflowMode, key: string) => workflowCall<{ started: string[] }>('POST', `/models/${mode}/downloads`, { key }),
  downloadAction: (mode: WorkflowMode, action: 'pause' | 'resume' | 'cancel' | 'retry') => workflowCall<unknown>('POST', `/models/${mode}/downloads/${action}`),
  removalOffer: (mode: WorkflowMode) => workflowCall<RemovalOffer>('GET', `/models/${mode}/removal`),
  acceptRemoval: (mode: WorkflowMode) => workflowCall<{ deleted: string[]; freed: number }>('POST', `/models/${mode}/removal`),
}
