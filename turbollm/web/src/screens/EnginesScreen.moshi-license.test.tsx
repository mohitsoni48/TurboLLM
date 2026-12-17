// moshi.cpp (#391): installing it first shows PersonaPlex's licence (NVIDIA Open Model License, credit to Kyutai's
// Moshi), and the install starts only once the user accepts it.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EnginesScreen } from './EnginesScreen'
import type { CatalogEngine, CustomEngineSource, Engine, EngineFit, EngineVariant } from '../lib/types'

const moshiInstall = { mutate: vi.fn(), isPending: false }

const MOSHI_VARIANT: EngineVariant = {
  id: 'moshi-source', label: 'CPU / CUDA', repo: 'Codes4Fun/moshi.cpp', requires: { platform: ['win32', 'linux'], arch: ['x64'] }, stability: 'experimental', hasPrebuilt: false,
}
const MOSHI_CATALOG: CatalogEngine = {
  id: 'moshi-cpp', name: 'moshi.cpp', kind: 'moshi-cpp', description: 'Recorded speech in, a spoken answer and transcript out with PersonaPlex.',
  provision: 'source', homepage: 'https://github.com/Codes4Fun/moshi.cpp', platforms: ['linux', 'win32'], support: 'experimental', sourceCommit: 'f1fabbd14a506076d4d0a9755811598220ee9e13',
  installEndpoint: '/api/v1/engines/moshi', supportedHere: true, installed: false, enabled: false, variants: [MOSHI_VARIANT],
} as CatalogEngine
const fitFor = (catalog: CatalogEngine): EngineFit => ({ engine: catalog, variants: [MOSHI_VARIANT], compatible: [MOSHI_VARIANT], recommended: false })

const state: {
  engines: Engine[]; customDisabled: CustomEngineSource[]; catalog: CatalogEngine[]; fits: EngineFit[]
  updates: Record<string, unknown>; provisioning: boolean; building: boolean
} = { engines: [], customDisabled: [], catalog: [], fits: [], updates: {}, provisioning: false, building: false }

vi.mock('../lib/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/queries')>()
  return {
    ...actual,
    useEngines: () => ({ data: { engines: state.engines, activeEngineId: '', customDisabled: state.customDisabled }, isError: false, refetch: vi.fn() }),
    useEngineBackends: () => ({ data: { backends: [] } }),
    useEngineCatalog: () => ({ data: { engines: state.catalog }, isLoading: false }),
    useEngineRecommendation: () => ({
      data: { hardware: { platform: 'win32', arch: 'x64', gpuVendor: 'nvidia', hasGpu: true, vramMb: 16000 }, recommendation: { recommended: null, fits: state.fits } },
      isLoading: false,
    }),
    useEngineUpdates: () => ({ data: { updates: state.updates, policies: {} } }),
    useSysInfo: () => ({ data: { os: 'win32/win32', cpu: '', cores: 0, ramMB: 0, gpus: [] } }),
    useStatus: () => ({
      data: state.provisioning ? { engine: { state: 'stopped' }, engineProvision: { active: true } }
        : state.building ? { engine: { state: 'stopped' }, engineBuild: { active: true, phase: 'compiling', engine: 'ik_llama.cpp', log: [], error: null } }
          : undefined,
    }),
    useBuild: () => ({
      start: { mutate: vi.fn(), isPending: false }, cancel: { mutate: vi.fn() },
      cuda: { mutate: vi.fn() }, installPrereq: { mutate: vi.fn() }, refresh: vi.fn(),
    }),
    useGitBranches: () => ({ data: undefined, isLoading: false, error: null }),
    useUpdatePolicyMutation: () => ({ mutate: vi.fn(), isPending: false }),
    useEngineMutations: () => {
      const noop = { mutate: vi.fn(), isPending: false }
      return {
        add: noop, rename: noop, remove: noop, disableCustom: noop, activate: noop, reprobe: noop, start: noop, stop: noop, restart: noop,
        deleteBuild: noop, purge: noop, forgetCustomSource: noop,
      }
    },
    useBackendInstall: () => {
      const noop = { mutate: vi.fn(), isPending: false }
      return {
        backend: noop, mlx: noop, rapidMlx: noop, mlxVlm: noop, vllm: noop, sglang: noop, litertLm: noop,
        turboquant: noop, strata: noop, 'moshi-cpp': moshiInstall, koboldcpp: noop, llamafile: noop, laya: noop,
        cancel: noop, remove: noop, enableBackend: noop,
        updateVllm: noop, updateSglang: noop, updateLitertLm: noop, updateMlx: noop, updateRapidMlx: noop,
        updateMlxVlm: noop, updateLaya: noop, updateTurboquant: noop, updateKoboldcpp: noop, updateLlamafile: noop, updateBackend: noop,
      }
    },
  }
})
vi.mock('../lib/link-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/link-queries')>()),
  useLinks: () => ({ data: [] }),
  useRemoteEngines: () => [],
}))
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  track: vi.fn(),
}))
vi.mock('../components/ui/sonner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/ui/sonner')>()),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }),
}))

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // A fresh element per render: re-rendering the identical element would bail out without
  // re-reading the mocked hooks.
  const tree = () => (
    <QueryClientProvider client={qc}>
      <MemoryRouter><EnginesScreen /></MemoryRouter>
    </QueryClientProvider>
  )
  const ui = render(tree())
  return { ...ui, qc, rerender: () => ui.rerender(tree()) }
}

const cardOf = async (title: string) =>
  (await screen.findByText(title, { selector: 'span' })).closest('.flex.flex-col.rounded-xl') as HTMLElement

describe('moshi.cpp install and PersonaPlex\'s licence', () => {
  beforeEach(() => {
    moshiInstall.mutate.mockReset()
    state.engines = []
    state.customDisabled = []
    state.catalog = [MOSHI_CATALOG]
    state.fits = [fitFor(MOSHI_CATALOG)]
  })

  it('shows the licence and the Kyutai credit before installing, and installs nothing on Cancel', async () => {
    renderScreen()
    await userEvent.click(within(await cardOf('moshi.cpp')).getByRole('button', { name: /Install/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('link', { name: 'NVIDIA Open Model License' })).toHaveAttribute('href', expect.stringContaining('nvidia-open-model-license'))
    expect(within(dialog).getByRole('link', { name: 'NVIDIA PersonaPlex 7B' })).toHaveAttribute('href', 'https://huggingface.co/nvidia/personaplex-7b-v1')
    expect(within(dialog).getByRole('link', { name: 'Kyutai Moshi (moshiko)' })).toBeInTheDocument()
    expect(within(dialog).getByRole('link', { name: 'CC-BY-4.0' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent(/a GGUF conversion included/)
    expect(moshiInstall.mutate).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(moshiInstall.mutate).not.toHaveBeenCalled()
  })

  it('installs once the licence is accepted', async () => {
    renderScreen()
    await userEvent.click(within(await cardOf('moshi.cpp')).getByRole('button', { name: /Install/ }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Accept and install' }))
    expect(moshiInstall.mutate).toHaveBeenCalledTimes(1)
  })
})
