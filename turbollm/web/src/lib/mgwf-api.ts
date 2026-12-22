// The workflow calls of the page (media-generation/workflows plan section 6): the capabilities read every client and
// media-generation/chat use, and the Workflows section's writes. Every call carries the page's credential and a
// deadline; a refusal is thrown as an ApiError carrying the daemon's error body.
import type { WorkflowCapabilities } from '@contract/media-workflows'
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
