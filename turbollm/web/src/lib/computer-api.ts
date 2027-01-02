// The daemon's Computer API (/api/v1/computer).
import type { ComputerOverview, Run, RunSummary, RunTarget } from '../../../src/contract/computer'
import { ApiError, authHeaders } from './api'

export const COMPUTER_URL = '/api/v1/computer'

async function send(path: string, method = 'GET', json?: unknown): Promise<Response> {
  const headers: Record<string, string> = { ...authHeaders() }
  if (json !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${COMPUTER_URL}${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) })
  if (res.ok) return res
  const data = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
  throw new ApiError(data?.error?.code ?? 'http_error', data?.error?.message ?? `Request failed with status ${res.status}.`, res.status)
}

const read = async <T>(path: string): Promise<T> => await (await send(path)).json() as T
const id = encodeURIComponent

export interface Answer {
  action: 'allow' | 'deny' | 'continue' | 'answer'
  text?: string
}

export const getOverview = () => read<ComputerOverview>('')
export const getRuns = async () => (await read<{ runs: RunSummary[] }>('/runs')).runs
export const getRun = (runId: string) => read<Run>(`/runs/${id(runId)}`)
export const getPicture = async (runId: string, name: string) => (await send(`/runs/${id(runId)}/pictures/${id(name)}`)).blob()
export const startRun = (task: string, target: RunTarget = 'browser') => send('/runs', 'POST', { task, target })
export const stopRun = (runId: string) => send(`/runs/${id(runId)}/stop`, 'POST')
export const answerRequest = (runId: string, requestId: string, answer: Answer) =>
  send(`/runs/${id(runId)}/requests/${id(requestId)}`, 'POST', answer)
export const deleteRun = (runId: string) => send(`/runs/${id(runId)}`, 'DELETE')
export const deleteAllRuns = () => send('/runs', 'DELETE')
export const clearBrowserData = () => send('/browser-data', 'DELETE')
