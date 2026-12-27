import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { queryKeys, useModels, useStatus } from './queries'
import type { EngineState, ModelsList, Status } from './types'

const api = vi.hoisted(() => ({ getStatus: vi.fn(), getModels: vi.fn() }))
vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof import('./api')>()), ...api }))

const status = (state: EngineState, key?: string) => ({
  engine: { state },
  model: key ? { key } : null,
} as Status)

const models = (active?: string) => ({
  models: ['previous', 'next'].map((key) => ({ key, loaded: key === active })),
  scanning: false,
  lastScanAt: 'same-scan',
} as ModelsList)

function mountQueries() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const view = renderHook(() => ({ models: useModels(), status: useStatus() }), { wrapper })
  return { ...view, client }
}

beforeEach(() => {
  api.getStatus.mockReset()
  api.getModels.mockReset()
})

describe('status reconciliation when the events stream cannot update the library', () => {
  it.each([
    ['stopping between models', status('stopping')],
    ['the old running model between polls', status('running', 'previous')],
  ] as const)('refreshes the loaded row after %s', async (_label, before) => {
    api.getStatus.mockResolvedValue(before)
    api.getModels.mockResolvedValue(models())
    const { client, result } = mountQueries()
    await waitFor(() => expect(result.current.models.data).toBeDefined())
    await waitFor(() => expect(result.current.status.data?.engine.state).toBe(before.engine.state))
    const callsBefore = api.getModels.mock.calls.length

    api.getStatus.mockResolvedValue(status('running', 'next'))
    api.getModels.mockResolvedValue(models('next'))
    await act(async () => { await client.refetchQueries({ queryKey: queryKeys.status }) })

    await waitFor(() => expect(result.current.models.data?.models[1]?.loaded).toBe(true))
    expect(api.getModels).toHaveBeenCalledTimes(callsBefore + 1)
    await act(async () => { await client.refetchQueries({ queryKey: queryKeys.status }) })
    expect(api.getModels).toHaveBeenCalledTimes(callsBefore + 1)
  })

  it('replaces a first models read still pending when status sees the new model running', async () => {
    let resolveFirst!: (value: ModelsList) => void
    api.getModels.mockReturnValueOnce(new Promise<ModelsList>((resolve) => { resolveFirst = resolve }))
      .mockResolvedValue(models('next'))
    api.getStatus.mockResolvedValue(status('stopping'))
    const { client, result } = mountQueries()
    await waitFor(() => expect(result.current.status.data?.engine.state).toBe('stopping'))
    expect(api.getModels).toHaveBeenCalledTimes(1)
    expect(result.current.models.data).toBeUndefined()

    api.getStatus.mockResolvedValue(status('running', 'next'))
    await act(async () => { await client.refetchQueries({ queryKey: queryKeys.status }) })
    await act(async () => { resolveFirst(models()) })
    await waitFor(() => expect(result.current.models.data?.models[1]?.loaded).toBe(true))
    await act(async () => { await client.refetchQueries({ queryKey: queryKeys.status }) })
    expect(result.current.models.data?.models[1]?.loaded).toBe(true)
    expect(api.getModels).toHaveBeenCalledTimes(2)
  })

  it('does not keep asking about a running model outside the library', async () => {
    api.getStatus.mockResolvedValue(status('stopping'))
    api.getModels.mockResolvedValue(models())
    const { client, result } = mountQueries()
    await waitFor(() => expect(result.current.models.data).toBeDefined())
    await waitFor(() => expect(result.current.status.data?.engine.state).toBe('stopping'))
    const callsBefore = api.getModels.mock.calls.length

    api.getStatus.mockResolvedValue(status('running', 'not-in-scanned-root'))
    await act(async () => { await client.refetchQueries({ queryKey: queryKeys.status }) })
    await act(async () => { await client.refetchQueries({ queryKey: queryKeys.status }) })
    expect(api.getModels).toHaveBeenCalledTimes(callsBefore)
  })

  it('leaves a row that already agrees with the new running status alone', async () => {
    api.getStatus.mockResolvedValue(status('stopping'))
    api.getModels.mockResolvedValue(models('next'))
    const { client, result } = mountQueries()
    await waitFor(() => expect(result.current.models.data).toBeDefined())
    await waitFor(() => expect(result.current.status.data?.engine.state).toBe('stopping'))
    const callsBefore = api.getModels.mock.calls.length

    api.getStatus.mockResolvedValue(status('running', 'next'))
    await act(async () => { await client.refetchQueries({ queryKey: queryKeys.status }) })
    expect(api.getModels).toHaveBeenCalledTimes(callsBefore)
  })
})
