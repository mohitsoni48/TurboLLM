// The Draft speculative mode is offered only where the engine would launch it: an engine that has --spec-type
// but captured neither `draft-simple` nor `draft` drops the draft model at launch (profile.ts), so the dialog
// must not offer a mode that silently does nothing.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ModelDetailDialog } from './ModelDetailDialog'
import { defaultGpu, defaultVllm } from '../../lib/types'
import type { LoadProfile, ModelDetail } from '../../lib/types'

const saveMutate = vi.fn()
const track = vi.fn()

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

function engine(flags: string[]) {
  return { engines: [{ id: 'e1', name: 'llama.cpp', kind: 'llama-server', capabilities: { kvTypes: ['f16'], flags } }], activeEngineId: 'e1' }
}

// Built ONCE at module scope: the dialog's effects key off object identity of `detail`, so a mock
// that rebuilds its fixtures on every render loops forever (see ModelDetailDialog.eject.test.tsx).
// `flags: []` would mean "unprobed, allow everything", so the "without" engine lists an unrelated flag.
// Built ONCE at module scope (see ModelDetailDialog.eject.test.tsx). DFlash is accepted on every engine here so the
// Speculative decoding section shows even when Draft is withheld.
const DFLASH = ['--spec-type', '--model-draft', 'spec-type:draft-dflash']
const ENGINE_WITHOUT_SPEC_TYPE = engine(['-c', '--model-draft'])
const ENGINE_DRAFT_SIMPLE = engine([...DFLASH, 'spec-type:draft-simple'])
const ENGINE_DRAFT_LEGACY = engine([...DFLASH, 'spec-type:draft'])
const ENGINE_NO_DRAFT_VALUE = engine(DFLASH)
const DETAIL = detail(0)
const FIXED_PRESETS = { presets: [], pinnedId: null }
let enginesState = ENGINE_DRAFT_SIMPLE
const detailState = DETAIL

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
})

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ModelDetailDialog modelKey="qwen4" onClose={vi.fn()} />
    </QueryClientProvider>,
  )
}

const modeButtons = () => screen.getAllByRole('button').map((b) => b.textContent).filter((t) => ['Off', 'MTP', 'NextN', 'Draft', 'DFlash'].includes(t ?? ''))

describe('ModelDetailDialog: Draft speculative mode is gated like the launch', () => {
  it('offered when the engine accepts spec-type draft-simple', async () => {
    enginesState = ENGINE_DRAFT_SIMPLE
    renderDialog()
    await screen.findByText('Speculative decoding')
    expect(modeButtons()).toEqual(['Off', 'Draft', 'DFlash'])
  })

  it('offered when the engine accepts the older spec-type draft', async () => {
    enginesState = ENGINE_DRAFT_LEGACY
    renderDialog()
    await screen.findByText('Speculative decoding')
    expect(modeButtons()).toContain('Draft')
  })

  it('offered when the engine has --model-draft but no --spec-type at all', async () => {
    enginesState = ENGINE_WITHOUT_SPEC_TYPE
    renderDialog()
    await screen.findByText('Speculative decoding')
    expect(modeButtons()).toEqual(['Off', 'Draft'])
  })

  it('withheld when the engine has --spec-type but captured no draft value', async () => {
    enginesState = ENGINE_NO_DRAFT_VALUE
    renderDialog()
    await screen.findByText('Speculative decoding')
    expect(modeButtons()).toEqual(['Off', 'DFlash'])
  })
})
