import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'

export type DiveMode = 'show_me' | 'do_it'
export type DivePace = 'deliberate' | 'balanced' | 'fast'
/** GET /api/v1/dive. A machine that cannot run Turbo Dive answers 501, and any other computer 403. */
export interface DiveState {
  enabled: boolean
  running: boolean
  problem: string | null
  settings: { shortcut: string; mode: DiveMode; do_it_agreed: boolean; pace: DivePace } | null
  shortcutProblem: string | null
  working: boolean
}
export interface DiveModel { name: string; sees: boolean }
/** One thing it did. `at` is in seconds. */
export interface DiveStep { at: number; mode: DiveMode; action: string; target: string | null; window: string; result: string }
export type DiveAsk = { do: 'open' } | { do: 'stop' } | { do: 'mode'; mode: DiveMode } | { do: 'pace'; pace: DivePace } | { do: 'shortcut'; keys: string }

export const diveKeys = {
  installed: ['dive', 'installed'] as const,
  state: ['dive', 'state'] as const,
  model: ['dive', 'model'] as const,
  history: ['dive', 'history'] as const,
}

/** Whether it can be offered here: its program is there, and this is the computer it runs on. */
export function useDiveInstalled() {
  return useQuery({ queryKey: diveKeys.installed, queryFn: async () => (await request<{ installed: boolean }>('/api/v1/dive/installed')).installed, retry: false }).data ?? false
}

/** Its state. The daemon announces every change (`dive`, live-events.ts), so nothing polls; no data means that it
 *  cannot be used from here, and then nothing of it is shown. */
export function useDive(enabled = true) {
  return useQuery({ enabled, queryKey: diveKeys.state, queryFn: () => request<DiveState>('/api/v1/dive'), retry: false })
}

export function useDiveModel(enabled: boolean) {
  return useQuery({ queryKey: diveKeys.model, queryFn: async () => (await request<{ model: DiveModel | null }>('/api/v1/dive/model')).model, enabled, retry: false })
}

export function useDiveHistory(enabled: boolean) {
  return useQuery({ queryKey: diveKeys.history, queryFn: async () => (await request<{ steps: DiveStep[] }>('/api/v1/dive/history')).steps, enabled, retry: false })
}

export function useDiveActions() {
  const qc = useQueryClient()
  const onSuccess = () => qc.invalidateQueries({ queryKey: ['dive'] })
  return {
    ask: useMutation({ mutationFn: (json: DiveAsk) => request('/api/v1/dive/do', { method: 'POST', json }), onSuccess }),
    start: useMutation({ mutationFn: () => request('/api/v1/dive/start', { method: 'POST', json: {} }), onSuccess }),
    clearHistory: useMutation({ mutationFn: () => request('/api/v1/dive/history', { method: 'DELETE' }), onSuccess }),
  }
}
