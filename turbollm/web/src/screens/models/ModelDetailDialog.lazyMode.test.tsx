// The "Per-layer embeddings" control (--lazy-mode) in a model's Advanced settings: shown only for a
// model that has a per-layer embedding table, on an engine whose own --help advertised the flag, with
// its values read from that engine (never hardcoded) and friendly labels for the three known ones.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ModelDetailDialog } from './ModelDetailDialog'
import { defaultGpu, defaultVllm } from '../../lib/types'
import type { LoadProfile, ModelDetail } from '../../lib/types'

const saveMutate = vi.fn()
const track = vi.fn()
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
    key: 'qwen4', name: 'qwen4', path: '/models/qwen4.gguf', dir: '/models', format: 'gguf',
    sizeBytes: 5e9, sizeLabel: '5 GB', arch: 'qwen4', quant: 'Q4_K_M', nativeCtx: 32768, blockCount: 32,
    headCountKv: 8, moe: false, expertCount: 0, nextnLayers: 0, vision: false, audio: false,
    mmprojPath: null, hasChatTemplate: true, reasoningEffort: false, embedding: false, incomplete: false,
    parseError: null, loaded: false, hasProfile: false, benchTps: null, lastTps: null, liveTps: null,
    compatibleWithActiveEngine: true, mtime: '', perLayerEmbdBytes,
    profile: profile(), vramFit: { estMb: 0, totalVramMb: 0, pct: 0, verdict: 'fits' },
    gpu: { name: 'Test GPU', vramMb: 16000 }, gpus: [{ name: 'Test GPU', vramMb: 16000 }], cores: 8,
  } as unknown as ModelDetail
}

function engine(flags: string[], enumValues?: string[]) {
  const flagInfo = enumValues ? [{ name: '--lazy-mode', kind: 'enum', enumValues }] : [{ name: '--lazy-mode', kind: 'valued' }]
  return { engines: [{ id: 'e1', name: 'llama.cpp', kind: 'llama-server', capabilities: { kvTypes: ['f16'], flags, flagInfo } }], activeEngineId: 'e1' }
}

// Built ONCE at module scope: the dialog's effects key off object identity of `detail`, so a mock
// that rebuilds its fixtures on every render loops forever (see ModelDetailDialog.eject.test.tsx).
// `flags: []` would mean "unprobed, allow everything", so the "without" engine lists an unrelated flag.
const ENGINE_WITH_LAZY_MODE = engine(['-c', '--lazy-mode'], ['on', 'auto', 'off'])
const ENGINE_WITHOUT_LAZY_MODE = engine(['-c'], ['on', 'auto', 'off'])
const ENGINE_WITH_UNPARSED_LAZY_MODE = engine(['-c', '--lazy-mode'])
const ENGINE_WITH_FORK_VALUE = engine(['-c', '--lazy-mode'], ['on', 'off', 'streaming'])
const DETAIL_WITH_TABLE = detail(10.73 * GIB)
const DETAIL_WITHOUT_TABLE = detail(0)
const FIXED_PRESETS = { presets: [], pinnedId: null }
let enginesState = ENGINE_WITH_LAZY_MODE
let detailState = DETAIL_WITH_TABLE

vi.mock('../../lib/queries', () => ({
  useEngines: () => ({ data: enginesState }),
  useModelDetail: () => ({ data: detailState }),
  useModelActions: () => ({
    load: { mutate: vi.fn(), isPending: false, error: null },
    eject: { mutate: vi.fn(), isPending: false },
    save: { mutate: saveMutate, isPending: false },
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
  useModels: () => ({ data: { models: [{ key: 'qwen4', loaded: false }] } }),
}))
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  track: (...a: unknown[]) => track(...a),
}))

beforeEach(() => {
  saveMutate.mockClear()
  track.mockClear()
  enginesState = ENGINE_WITH_LAZY_MODE
  detailState = DETAIL_WITH_TABLE
})

async function openAdvancedSettings() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ModelDetailDialog modelKey="qwen4" onClose={vi.fn()} />
    </QueryClientProvider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: /^advanced$/i }))
}

function perLayerSelect(): HTMLSelectElement {
  // `Row` is label text + hint in one div and the control in a sibling, both under the row's root.
  const row = screen.getByText('Per-layer embeddings').parentElement?.parentElement
  return row?.querySelector('select') as HTMLSelectElement
}

describe('ModelDetailDialog: Per-layer embeddings (--lazy-mode)', () => {
  it('control shown for a model with a table on an engine with --lazy-mode', async () => {
    await openAdvancedSettings()
    expect(await screen.findByText('Per-layer embeddings')).toBeTruthy()
    expect(screen.getByText(/11\.5 GB/)).toBeTruthy()
  })

  it('hidden without a table', async () => {
    detailState = DETAIL_WITHOUT_TABLE
    await openAdvancedSettings()
    expect(screen.queryByText('Per-layer embeddings')).toBeNull()
  })

  it('hidden when the engine lacks the flag', async () => {
    enginesState = ENGINE_WITHOUT_LAZY_MODE
    await openAdvancedSettings()
    expect(screen.queryByText('Per-layer embeddings')).toBeNull()
  })

  it('hidden when the flag is advertised but no values could be read from its help', async () => {
    enginesState = ENGINE_WITH_UNPARSED_LAZY_MODE
    await openAdvancedSettings()
    expect(screen.queryByText('Per-layer embeddings')).toBeNull()
  })

  it('friendly labels for on/off/auto, raw for unknown', async () => {
    enginesState = ENGINE_WITH_FORK_VALUE
    await openAdvancedSettings()
    await screen.findByText('Per-layer embeddings')
    const options = Array.from(perLayerSelect().options)
    expect(options.map((o) => o.textContent)).toEqual(['engine default', 'Disk (read on demand)', 'RAM (keep loaded)', 'streaming'])
    expect(options.map((o) => o.value)).toEqual(['engine default', 'on', 'off', 'streaming'])
  })

  it('labels auto with the engine threshold', async () => {
    await openAdvancedSettings()
    await screen.findByText('Per-layer embeddings')
    expect(Array.from(perLayerSelect().options).map((o) => o.textContent)).toContain('Auto (disk if over 4 GiB)')
  })

  it('shows a probed value named like an Object.prototype member as itself, not as a function', async () => {
    enginesState = engine(['-c', '--lazy-mode'], ['on', 'constructor', 'toString'])
    await openAdvancedSettings()
    await screen.findByText('Per-layer embeddings')
    expect(Array.from(perLayerSelect().options).map((o) => o.textContent)).toEqual(['engine default', 'Disk (read on demand)', 'constructor', 'toString'])
  })

  it('saves the chosen value and tracks it', async () => {
    await openAdvancedSettings()
    await screen.findByText('Per-layer embeddings')
    await userEvent.selectOptions(perLayerSelect(), 'on')
    expect(track).toHaveBeenCalledWith('models', 'set_model_lazy_mode')
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }))
    expect(saveMutate.mock.calls[0][0].profile.lazyMode).toBe('on')
  })

  it('leaves lazyMode out of the saved profile when it was never touched', async () => {
    await openAdvancedSettings()
    await screen.findByText('Per-layer embeddings')
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }))
    expect(saveMutate.mock.calls[0][0].profile.lazyMode).toBeUndefined()
  })
})
