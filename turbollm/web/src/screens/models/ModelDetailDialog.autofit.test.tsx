// The model dialog in llama.cpp's fit mode (plan task 10): the bar shows the estimate for the whole model on the GPU,
// labelled as an estimate, with a line that llama.cpp keeps whatever does not fit in system RAM; the Auto-fit toggles
// show only on an engine that probed --fit; the sliders hide only while the fit is really on, and moving one never
// writes an Auto-fit flag the user did not choose.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ModelDetailDialog } from './ModelDetailDialog'
import { defaultGpu, defaultLitertLm, defaultVllm } from '../../lib/types'
import type { LoadProfile, ModelDetail, UserSetProfile } from '../../lib/types'

const saveMutate = vi.fn()
const requestLoad = vi.fn()

function auto(over: Partial<LoadProfile> = {}): LoadProfile {
  return {
    ctx: 8192, ngl: 99, nCpuMoe: 6, parallel: 1, kvUnified: true, kvTypeK: 'f16', kvTypeV: 'f16',
    flashAttn: 'on', kvOffload: true, threads: 0, threadsBatch: 0, useMmproj: false, mmprojGpu: true,
    imageMaxTokens: 0, cacheReuse: 256, useJinja: true, chatTemplateFile: '', speculative: 'off',
    mtpHeadPath: '', draftModelPath: '',
    sampling: { temp: 0.8, topP: 0.95, topK: 40, minP: 0.05, repeatPenalty: 1, presencePenalty: 0, frequencyPenalty: 0, stop: [] },
    contextOverflow: 'shift', nKeep: 0, ropeScalingType: 'none', ropeFreqBase: 0, ropeFreqScale: 0,
    gpu: defaultGpu(), vllm: defaultVllm(), litertLm: defaultLitertLm(), extraArgs: [],
    ...over,
  }
}

function detailFor(profile: LoadProfile, model: { moe: boolean; sizeBytes?: number }): ModelDetail {
  return {
    key: 'qwen-moe', name: 'Qwen MoE', path: '/models/qwen-moe.gguf', dir: '/models', format: 'gguf',
    sizeBytes: model.sizeBytes ?? 8e9, sizeLabel: '8 GB', arch: 'qwen3moe', quant: 'Q4_K_M', nativeCtx: 32768, blockCount: 40,
    headCountKv: 4, headDim: 128, moe: model.moe, expertCount: model.moe ? 128 : 0, nextnLayers: 0, vision: false, audio: false,
    mmprojPath: null, mmprojSizeBytes: 0, hasChatTemplate: true, reasoningEffort: false, embedding: false, incomplete: false,
    parseError: null, loaded: false, hasProfile: false, benchTps: null, lastTps: null, liveTps: null,
    compatibleWithActiveEngine: true, mtime: '',
    profile, saved: {} as UserSetProfile, autoProfile: profile,
    vramFit: { estMb: 0, totalVramMb: 0, pct: 0, verdict: 'fits' },
    gpu: { name: 'Test GPU', vramMb: 16000 }, gpus: [{ name: 'Test GPU', vramMb: 16000 }], cores: 8,
  } as unknown as ModelDetail
}

const engineWith = (flags: string[]) => ({ engines: [{ id: 'e1', name: 'llama.cpp', kind: 'llama-server', capabilities: { kvTypes: ['f16'], flags } }], activeEngineId: 'e1' })
const FIT_ENGINE = engineWith(['--fit', '--fit-target'])

// The dialog's effects key off the detail's identity: one object per fixture, never rebuilt on render.
const MOE_FIT = detailFor(auto({ nglFit: true, nCpuMoeFit: true }), { moe: true })
const MOE_FIT_SPLIT = detailFor(auto({ nglFit: true, nCpuMoeFit: true, gpu: { ...defaultGpu(), tensorSplit: [3, 1] } }), { moe: true })
const DENSE_FIT = detailFor(auto({ nglFit: true, nCpuMoe: 0 }), { moe: false })
const MOE_FIT_HUGE = detailFor(auto({ nglFit: true, nCpuMoeFit: true }), { moe: true, sizeBytes: 30e9 })

let detail: ModelDetail = MOE_FIT
let engines = FIT_ENGINE

vi.mock('../../lib/queries', () => ({
  useEngines: () => ({ data: engines }),
  useModelDetail: () => ({ data: detail }),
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
  useStatus: () => ({ data: { engine: { state: 'stopped' } } }),
  useModelPresets: () => ({ data: { presets: [], pinnedId: null } }),
  useModelPresetMutations: () => ({
    apply: { mutate: vi.fn() }, create: { mutate: vi.fn(), isPending: false },
    update: { mutate: vi.fn(), isPending: false }, remove: { mutate: vi.fn() },
  }),
  useModels: () => ({ data: { models: [{ key: 'qwen-moe', loaded: false }] } }),
}))
vi.mock('../../lib/model-loader', () => ({
  useModelLoader: () => ({ requestLoad, isPending: false, pendingKey: undefined, loadError: null }),
}))
vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  track: vi.fn(),
}))

beforeEach(() => {
  saveMutate.mockReset()
  requestLoad.mockReset()
  detail = MOE_FIT
  engines = FIT_ENGINE
})

async function open(d: ModelDetail, e = FIT_ENGINE): Promise<void> {
  detail = d
  engines = e
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ModelDetailDialog modelKey={d.key} onClose={vi.fn()} />
    </QueryClientProvider>,
  )
  await screen.findByText('Sampling')
}

const FIT_TITLE = 'Estimated VRAM with the whole model on the GPU'
const FIT_LINE = "Auto-fit is on: llama.cpp keeps whatever doesn't fit in system RAM."
const OLD_NOTE = /no estimate is shown/

function slider(label: string): HTMLInputElement {
  const row = screen.getByText(label).closest('div')!.parentElement!
  return row.querySelector('input[type="range"]') as HTMLInputElement
}

const toggle = (label: RegExp) => screen.getByRole('checkbox', { name: label })

async function loadOverrides(): Promise<UserSetProfile> {
  await userEvent.click(screen.getByRole('button', { name: /load model/i }))
  saveMutate.mock.calls.at(-1)![1].onSuccess()
  return requestLoad.mock.calls[0][1].overrides
}

function expectPinnedView(): void {
  expect(screen.queryByText(FIT_TITLE)).toBeNull()
  expect(screen.getByText('Estimated VRAM')).toBeTruthy()
  expect(screen.getByText('MoE experts on CPU')).toBeTruthy()
  expect(screen.getByText('GPU layers')).toBeTruthy()
}

describe('ModelDetailDialog: llama.cpp\'s fit', () => {
  it('1. MoE Auto-fit on a --fit engine shows the full-GPU estimate, the fit line, the toggle on and no sliders', async () => {
    await open(MOE_FIT)
    expect(screen.getByText(FIT_TITLE)).toBeTruthy()
    expect(screen.getByText(FIT_LINE)).toBeTruthy()
    expect(screen.queryByText(OLD_NOTE)).toBeNull()
    expect((toggle(/Auto-fit MoE CPU offload/) as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByText('MoE experts on CPU')).toBeNull()
    expect(screen.queryByText('GPU layers')).toBeNull()
  })

  it('2. the same profile on an unprobed engine: no Auto-fit toggle, both sliders, the plain estimate', async () => {
    await open(MOE_FIT, engineWith([]))
    expect(screen.queryByRole('checkbox', { name: /Auto-fit/ })).toBeNull()
    expectPinnedView()
  })

  it('3. the same profile on a probed engine without --fit: as on an unprobed one', async () => {
    await open(MOE_FIT, engineWith(['--parallel']))
    expect(screen.queryByRole('checkbox', { name: /Auto-fit/ })).toBeNull()
    expectPinnedView()
  })

  it('4. a pinned tensor split blocks the fit: the plain estimate and both sliders', async () => {
    await open(MOE_FIT_SPLIT)
    expectPinnedView()
  })

  it('5. dense Auto-fit on a --fit engine: the GPU-layers toggle on and no GPU-layers slider', async () => {
    await open(DENSE_FIT)
    expect((toggle(/Auto-fit GPU layers/) as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByText('GPU layers')).toBeNull()
  })

  it('6. moving the MoE slider in the pinned view sends the number and no Auto-fit flag', async () => {
    await open(MOE_FIT, engineWith([]))
    fireEvent.change(slider('MoE experts on CPU'), { target: { value: '12' } })
    const overrides = await loadOverrides()
    expect(overrides.nCpuMoe).toBe(12)
    expect('nglFit' in overrides || 'nCpuMoeFit' in overrides).toBe(false)
  })

  it('7. turning the MoE Auto-fit toggle off sends an explicit Auto-fit off', async () => {
    await open(MOE_FIT)
    await userEvent.click(toggle(/Auto-fit MoE CPU offload/))
    const overrides = await loadOverrides()
    expect(overrides.nCpuMoeFit).toBe(false)
  })

  it('8. a whole model bigger than the card reads as kept in system RAM, in the warning colour', async () => {
    await open(MOE_FIT_HUGE)
    expect(screen.getByText(/won't all fit: llama\.cpp keeps the rest in system RAM/)).toBeTruthy()
    const bar = screen.getByText(FIT_TITLE).closest('.rounded-md') as HTMLElement
    expect(bar.querySelector('[style*="--err"]')).toBeNull()
  })

  it('9a. the MoE toggle hint says when Auto-fit is on by default, and never "off by default"', async () => {
    await open(MOE_FIT)
    expect(screen.getByText('Let llama.cpp decide the GPU/CPU split for MoE experts at load time. On by default for a separate NVIDIA or AMD GPU when this engine supports it.')).toBeTruthy()
    expect(screen.queryByText(/off by default/i)).toBeNull()
  })

  it('9b. the GPU-layers toggle hint says the same', async () => {
    await open(DENSE_FIT)
    expect(screen.getByText('Let llama.cpp decide how many layers fit on the GPU at load time. On by default for a separate NVIDIA or AMD GPU when this engine supports it.')).toBeTruthy()
    expect(screen.queryByText(/off by default/i)).toBeNull()
  })
})
