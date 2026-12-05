// Two inline warnings next to the "Per-layer embeddings" control: (a) a setting that turns mmap off
// pulls the whole table into RAM; (b) the active engine has no --lazy-mode, so a big table stays in RAM.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ModelDetailDialog } from './ModelDetailDialog'
import { defaultGpu, defaultVllm } from '../../lib/types'
import type { LoadProfile, ModelDetail } from '../../lib/types'

const GIB = 2 ** 30

function profile(): LoadProfile {
  return {
    ctx: 8192, ngl: 0, nCpuMoe: 0, parallel: 1, kvUnified: true, kvTypeK: 'f16', kvTypeV: 'f16',
    flashAttn: 'auto', kvOffload: true, threads: 0, threadsBatch: 0, useMmproj: false, mmprojGpu: false,
    imageMaxTokens: 0, cacheReuse: 0, useJinja: true, chatTemplateFile: '', speculative: 'off',
    mtpHeadPath: '', draftModelPath: '',
    sampling: { temp: 0.8, topP: 0.95, topK: 40, minP: 0.05, repeatPenalty: 1, presencePenalty: 0, frequencyPenalty: 0, stop: [] },
    contextOverflow: 'shift', nKeep: 0, ropeScalingType: 'none', ropeFreqBase: 0, ropeFreqScale: 0,
    gpu: defaultGpu(), vllm: defaultVllm(), extraArgs: [],
  }
}

function detail(perLayerEmbdBytes: number): ModelDetail {
  return {
    key: 'm', name: 'm', path: '/models/m.gguf', dir: '/models', format: 'gguf',
    sizeBytes: 5e9, sizeLabel: '5 GB', arch: 'qwen4', quant: 'Q4_K_M', nativeCtx: 32768, blockCount: 32,
    headCountKv: 8, moe: false, expertCount: 0, nextnLayers: 0, vision: false, audio: false,
    mmprojPath: null, hasChatTemplate: true, reasoningEffort: false, embedding: false, incomplete: false,
    parseError: null, loaded: false, hasProfile: false, benchTps: null, lastTps: null, liveTps: null,
    compatibleWithActiveEngine: true, mtime: '', perLayerEmbdBytes,
    profile: profile(), vramFit: { estMb: 0, totalVramMb: 0, pct: 0, verdict: 'fits' },
    gpu: { name: 'Test GPU', vramMb: 16000 }, gpus: [{ name: 'Test GPU', vramMb: 16000 }], cores: 8,
  } as unknown as ModelDetail
}

const FLAG_INFO = [
  { name: '--lazy-mode', kind: 'enum', enumValues: ['on', 'auto', 'off'] },
  { name: '--load-mode', kind: 'enum', enumValues: ['mmap', 'none', 'dio'] },
]
const WITH_LAZY_FLAGS = ['-c', '--lazy-mode', '--load-mode', '--no-mmap']
const WITHOUT_LAZY_FLAGS = ['-c', '--load-mode', '--no-mmap']

function eng(id: string, name: string, flags: string[]) {
  return { id, name, kind: 'llama-server', capabilities: { kvTypes: ['f16'], flags, flagInfo: FLAG_INFO } }
}

// Built once at module scope: the dialog's effects key off object identity (see the lazyMode test).
const ENGINES_WITH_LAZY = { engines: [eng('e1', 'llama.cpp', WITH_LAZY_FLAGS)], activeEngineId: 'e1' }
const ENGINES_ACTIVE_WITHOUT_LAZY = {
  engines: [eng('e1', 'Stock llama.cpp', WITHOUT_LAZY_FLAGS), eng('e2', 'TurboQuant fork', WITH_LAZY_FLAGS)],
  activeEngineId: 'e1',
}
const ENGINES_NONE_WITH_LAZY = { engines: [eng('e1', 'Stock llama.cpp', WITHOUT_LAZY_FLAGS)], activeEngineId: 'e1' }
const QWEN4 = detail(10.73 * GIB)
const GEMMA = detail(2.15 * GIB)
const FIXED_PRESETS = { presets: [], pinnedId: null }
let enginesState = ENGINES_WITH_LAZY
let detailState = QWEN4

vi.mock('../../lib/queries', () => ({
  useEngines: () => ({ data: enginesState }),
  useModelDetail: () => ({ data: detailState }),
  useModelActions: () => ({
    load: { mutate: vi.fn(), isPending: false, error: null },
    eject: { mutate: vi.fn(), isPending: false },
    save: { mutate: vi.fn(), isPending: false },
    reset: { mutate: vi.fn(), isPending: false },
  }),
  useBenchActions: () => ({
    start: { mutate: vi.fn(), isPending: false, error: null },
    cancel: { mutate: vi.fn() },
    save: { mutate: vi.fn() },
  }),
  useBenchState: () => null,
  useStatus: () => ({ data: { engine: { state: 'running' } } }),
  useModelPresets: () => ({ data: FIXED_PRESETS }),
  useModelPresetMutations: () => ({
    apply: { mutate: vi.fn() }, create: { mutate: vi.fn(), isPending: false },
    update: { mutate: vi.fn(), isPending: false }, remove: { mutate: vi.fn() },
  }),
  useModels: () => ({ data: { models: [{ key: 'm', loaded: false }] } }),
}))
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  track: vi.fn(),
}))

beforeEach(() => {
  enginesState = ENGINES_WITH_LAZY
  detailState = QWEN4
})

async function openAdvancedSettings() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ModelDetailDialog modelKey="m" onClose={vi.fn()} />
    </QueryClientProvider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: /^advanced$/i }))
}

const intoRam = (size: string) => new RegExp(`Loads this model's ${size} per-layer embedding table into RAM\\.`)
const noDiskRead = /can't read this model's .* per-layer embedding table from disk/

async function chooseSelect(labelText: string, value: string) {
  const row = screen.getByText(labelText).parentElement?.parentElement
  await userEvent.selectOptions(row?.querySelector('select') as HTMLSelectElement, value)
}

describe('per-layer embeddings warning (a): the table would be read into RAM', () => {
  it('shown for Qwen4 with No-mmap on', async () => {
    await openAdvancedSettings()
    await userEvent.click(screen.getByLabelText(/disable memory-mapping/i))
    expect(screen.getByText(intoRam('11\\.5 GB'))).toBeTruthy()
  })

  it('shown with Load mode none', async () => {
    await openAdvancedSettings()
    await chooseSelect('Load mode', 'none')
    expect(screen.getByText(intoRam('11\\.5 GB'))).toBeTruthy()
  })

  it('not shown with Load mode mmap', async () => {
    await openAdvancedSettings()
    await chooseSelect('Load mode', 'mmap')
    expect(screen.queryByText(intoRam('.*'))).toBeNull()
  })

  it('not shown for Gemma under default settings', async () => {
    detailState = GEMMA
    await openAdvancedSettings()
    await userEvent.click(screen.getByLabelText(/disable memory-mapping/i))
    expect(screen.queryByText(intoRam('.*'))).toBeNull()
  })

  it('shown for Gemma with Disk selected and No-mmap on', async () => {
    detailState = GEMMA
    await openAdvancedSettings()
    await chooseSelect('Per-layer embeddings', 'on')
    await userEvent.click(screen.getByLabelText(/disable memory-mapping/i))
    expect(screen.getByText(intoRam('2\\.3 GB'))).toBeTruthy()
  })
})

describe('per-layer embeddings warning (b): the active engine cannot read it from disk', () => {
  it('shown for Qwen4 on an engine whose flags lack --lazy-mode', async () => {
    enginesState = ENGINES_NONE_WITH_LAZY
    await openAdvancedSettings()
    expect(screen.getByText(noDiskRead)).toBeTruthy()
    expect(screen.getByText(/Stock llama\.cpp can't read/)).toBeTruthy()
  })

  it('names an installed engine whose flags include it', async () => {
    enginesState = ENGINES_ACTIVE_WITHOUT_LAZY
    await openAdvancedSettings()
    expect(screen.getByText(/TurboQuant fork can\./)).toBeTruthy()
  })

  it('leaves the second sentence out when none does', async () => {
    enginesState = ENGINES_NONE_WITH_LAZY
    await openAdvancedSettings()
    expect(screen.getByText(noDiskRead).textContent).not.toMatch(/ can\.$/)
  })

  it('not shown for Gemma under default settings', async () => {
    enginesState = ENGINES_NONE_WITH_LAZY
    detailState = GEMMA
    await openAdvancedSettings()
    expect(screen.queryByText(noDiskRead)).toBeNull()
  })

  it('not shown when the active engine has --lazy-mode', async () => {
    await openAdvancedSettings()
    expect(screen.queryByText(noDiskRead)).toBeNull()
  })
})
