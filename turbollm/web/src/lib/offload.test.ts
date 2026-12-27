// The model dialog decides fit vs pinned exactly as the daemon does (plan task 8). The web bundle cannot import daemon
// code (vram-parity.test.ts), so this mirrors src/models/offload.ts and checks it against the daemon's own case table:
// a row's plan is 'fit' exactly when the web fitBlocker finds nothing in the way.
import { describe, expect, it } from 'vitest'
import { OFFLOAD_ARG_TOKENS, engineSupportsFit, fitBlocker, fullGpuProfile, requestsFit, pinWhereOffloadNumbersSet } from './offload'
import type { GpuProfile, LoadProfile, ModelEntry } from './types'

type OffloadPlan =
  | { kind: 'fit'; fitTargetMb: number | null }
  | { kind: 'pinned'; ngl: number | null; nCpuMoe: number | null }

interface PlanCase {
  name: string
  overrides: Partial<LoadProfile>
  moe: boolean
  flags: string[]
  gpuDetected: boolean
  headroomMb: number | undefined
  expected: OffloadPlan
}

const FIT_FLAGS = ['--fit', '--fit-target', '--parallel', '--n-cpu-moe']
const PROBED_WITHOUT_FIT = ['--parallel', '--n-cpu-moe']
const IK_LLAMA_FLAGS = ['--fit', '--fit-margin', '--parallel', '--n-cpu-moe']
const MOE_FIT = { nCpuMoeFit: true }
const DENSE_FIT = { nglFit: true }
const layerSplit = (tensorSplit: number[]): GpuProfile => ({ splitMode: 'layer', tensorSplit, mainGpu: -1, tensorParallelSize: 1 })

// Every case starts from ngl 99 / nCpuMoe 10 with no fit requested (PINNED_BASE below), then applies `overrides`.
// A verbatim copy of the table in src/models/offload.test.ts, whose last test fails when the two differ.
const PLAN_CASES: PlanCase[] = [
  { name: 'MoE fit on a --fit engine', overrides: MOE_FIT, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'fit', fitTargetMb: 1024 } },
  { name: 'dense fit on a --fit engine', overrides: DENSE_FIT, moe: false, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'fit', fitTargetMb: 1024 } },
  { name: 'MoE fit on an unprobed engine', overrides: MOE_FIT, moe: true, flags: [], gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'dense fit on an unprobed engine', overrides: DENSE_FIT, moe: false, flags: [], gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: null } },
  { name: 'MoE fit on a probed engine without --fit', overrides: MOE_FIT, moe: true, flags: PROBED_WITHOUT_FIT, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'dense fit on a probed engine without --fit', overrides: DENSE_FIT, moe: false, flags: PROBED_WITHOUT_FIT, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: null } },
  { name: 'MoE fit on ik_llama.cpp, whose --fit is off unless asked for', overrides: MOE_FIT, moe: true, flags: IK_LLAMA_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'dense fit on ik_llama.cpp', overrides: DENSE_FIT, moe: false, flags: IK_LLAMA_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: null } },
  { name: 'headroom 0 (spill sentinel) sends no fit target', overrides: MOE_FIT, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 0, expected: { kind: 'fit', fitTargetMb: null } },
  { name: 'no headroom sends no fit target', overrides: MOE_FIT, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: undefined, expected: { kind: 'fit', fitTargetMb: null } },
  { name: 'extra args -ot block the fit', overrides: { ...MOE_FIT, extraArgs: ['-ot', 'x'] }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'extra args -ts block the fit', overrides: { ...MOE_FIT, extraArgs: ['-ts', '3,1'] }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'extra args -sm row block the fit', overrides: { ...MOE_FIT, extraArgs: ['-sm', 'row'] }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'extra args --fit off block the fit', overrides: { ...MOE_FIT, extraArgs: ['--fit', 'off'] }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'a pinned layer tensor split blocks the fit', overrides: { ...MOE_FIT, gpu: layerSplit([3, 1]) }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'row split blocks the fit', overrides: { ...MOE_FIT, gpu: { ...layerSplit([]), splitMode: 'row' } }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'one pinned card (split none) keeps the fit', overrides: { ...MOE_FIT, gpu: { ...layerSplit([]), splitMode: 'none', mainGpu: 1 } }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'fit', fitTargetMb: 1024 } },
  { name: 'ngl 0 on a GPU box is an explicit -ngl 0', overrides: { ngl: 0 }, moe: false, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 0, nCpuMoe: null } },
  { name: 'ngl 0 with no GPU emits no offload flags', overrides: { ngl: 0 }, moe: true, flags: FIT_FLAGS, gpuDetected: false, headroomMb: 1024, expected: { kind: 'pinned', ngl: null, nCpuMoe: null } },
  { name: 'MoE with only nglFit stays pinned (Finding D)', overrides: DENSE_FIT, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: 10 } },
  { name: 'dense with only nCpuMoeFit stays pinned', overrides: MOE_FIT, moe: false, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'pinned', ngl: 99, nCpuMoe: null } },
  { name: 'the user\'s own --fit-target does not block the fit', overrides: { ...MOE_FIT, extraArgs: ['--fit-target', '512'] }, moe: true, flags: FIT_FLAGS, gpuDetected: true, headroomMb: 1024, expected: { kind: 'fit', fitTargetMb: 1024 } },
]

const PINNED_BASE: Partial<LoadProfile> = { ngl: 99, nCpuMoe: 10, nglFit: false, nCpuMoeFit: false }

function profileFor(overrides: Partial<LoadProfile>): LoadProfile {
  return { ...PINNED_BASE, gpu: layerSplit([]), extraArgs: [], ...overrides } as LoadProfile
}

const modelFor = (moe: boolean, blockCount = 32) => ({ moe, blockCount }) as ModelEntry

describe('fitBlocker mirrors the daemon\'s plan table', () => {
  for (const c of PLAN_CASES) {
    it(c.name, () => {
      expect(fitBlocker(profileFor(c.overrides), modelFor(c.moe), c.flags) === null).toBe(c.expected.kind === 'fit')
    })
  }
})

describe('the rest of the mirror', () => {
  it('OFFLOAD_ARG_TOKENS: exactly the 15 offload, split and fit spellings', () => {
    expect([...OFFLOAD_ARG_TOKENS].sort()).toEqual([
      '-ngl', '--gpu-layers', '--n-gpu-layers', '-ot', '--override-tensor', '-cmoe', '--cpu-moe', '-ncmoe',
      '--n-cpu-moe', '-ts', '--tensor-split', '-sm', '--split-mode', '-fit', '--fit',
    ].sort())
  })

  it('engineSupportsFit: needs --fit and --fit-target', () => {
    expect(engineSupportsFit(['--fit', '--fit-target'])).toBe(true)
    expect(engineSupportsFit(['--fit'])).toBe(false)
    expect(engineSupportsFit([])).toBe(false)
    expect(engineSupportsFit(['--fit-target'])).toBe(false)
  })

  it('requestsFit: MoE reads nCpuMoeFit, dense reads nglFit', () => {
    expect(requestsFit({ nCpuMoeFit: true }, { moe: true })).toBe(true)
    expect(requestsFit({ nglFit: true }, { moe: true })).toBe(false)
    expect(requestsFit({ nglFit: true }, { moe: false })).toBe(true)
    expect(requestsFit({ nCpuMoeFit: true }, { moe: false })).toBe(false)
  })

  it('fitBlocker: the reasons come in the daemon\'s order', () => {
    const everyBlocker = profileFor({ gpu: { ...layerSplit([3, 1]), splitMode: 'row' }, extraArgs: ['-ot', 'exps=CPU'] })
    const moe = modelFor(true)
    expect(fitBlocker(everyBlocker, moe, [])).toBe('not-requested')
    const requested = { ...everyBlocker, nCpuMoeFit: true }
    expect(fitBlocker(requested, moe, [])).toBe('engine')
    expect(fitBlocker(requested, moe, FIT_FLAGS)).toBe('split-mode')
    expect(fitBlocker({ ...requested, gpu: layerSplit([3, 1]) }, moe, FIT_FLAGS)).toBe('tensor-split')
    expect(fitBlocker({ ...requested, gpu: layerSplit([]) }, moe, FIT_FLAGS)).toBe('extra-args')
  })

  // The daemon's rule: a layer that sets an offload number loads pinned unless it asks for the fit itself.
  it.each([
    ['no number: the shown profile\'s own flags', { ctx: 4096 }, { nglFit: true, nCpuMoeFit: true }],
    ['a set ngl pins', { ngl: 99 }, { nglFit: false, nCpuMoeFit: false }],
    ['a set nCpuMoe of 0 pins', { nCpuMoe: 0 }, { nglFit: false, nCpuMoeFit: false }],
    ['an Auto-fit the user turned on wins over the number', { nCpuMoe: 3, nCpuMoeFit: true }, { nglFit: false, nCpuMoeFit: true }],
  ])('pinWhereOffloadNumbersSet: %s', (_name, userSet, flags) => {
    const shown = profileFor({ nglFit: true, nCpuMoeFit: true })
    expect(pinWhereOffloadNumbersSet(shown, userSet)).toEqual({ ...shown, ...flags })
  })

  it('fullGpuProfile: every layer on the GPU, no experts on the CPU', () => {
    const p = profileFor({})
    expect(fullGpuProfile(p, { blockCount: 40 })).toMatchObject({ ngl: 41, nCpuMoe: 0 })
    expect(fullGpuProfile(p, { blockCount: 0 }).ngl).toBe(99)
  })
})
