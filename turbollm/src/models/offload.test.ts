import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deriveDefault, type GpuProfile, type LoadProfile } from './profile'
import {
  OFFLOAD_ARG_TOKENS,
  effectiveOffload,
  engineSupportsFit,
  explicitFit,
  fitBlocker,
  fitByDefaultHost,
  fitTargetMb,
  fullGpuProfile,
  pinWhereOffloadNumbersSet,
  planOffload,
  requestsFit,
  withAutoFitOff,
  type OffloadPlan,
} from './offload'
import type { ModelEntry } from './scanner'
import type { GpuInfo, SysInfo } from '../sysinfo/sysinfo'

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
// The web suite holds a verbatim copy (web/src/lib/offload.test.ts); the last test here fails when the two differ.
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

const gpuSys: SysInfo = {
  os: 'win32/x64', cpu: 'Test CPU', cores: 16, ramMB: 65536,
  gpus: [{ name: 'Test GPU', vramMb: 16000, vendor: 'nvidia' }],
}

const denseModel: ModelEntry = {
  key: 'dense-test', name: 'Dense Test', path: 'x.gguf', dir: '.', format: 'gguf',
  sizeBytes: 1e9, sizeLabel: '1B', arch: 'llama', quant: 'Q4_K_M', nativeCtx: 8192,
  blockCount: 32, headCountKv: 8, headDim: 0, moe: false, expertCount: 0, nextnLayers: 0,
  vision: false, audio: false, mmprojPath: null, mmprojSizeBytes: 0, perLayerEmbdBytes: 0, hasChatTemplate: true, reasoningEffort: false, embedding: false,
  incomplete: false, parseError: null, loaded: false, hasProfile: false,
  benchTps: null, mtime: '',
}

const moeModel: ModelEntry = { ...denseModel, key: 'moe-test', name: 'MoE Test', moe: true, expertCount: 8 }

const PINNED_BASE: Partial<LoadProfile> = { ngl: 99, nCpuMoe: 10, nglFit: false, nCpuMoeFit: false }

function modelFor(moe: boolean): ModelEntry {
  return moe ? moeModel : denseModel
}

function profileFor(model: ModelEntry, overrides: Partial<LoadProfile>): LoadProfile {
  return { ...deriveDefault(model, gpuSys), ...PINNED_BASE, ...overrides }
}

for (const c of PLAN_CASES) {
  test(`planOffload: ${c.name}`, () => {
    const model = modelFor(c.moe)
    const plan = planOffload(profileFor(model, c.overrides), model, { flags: c.flags }, { gpuDetected: c.gpuDetected, headroomMb: c.headroomMb })
    assert.deepEqual(plan, c.expected)
  })
}

test('OFFLOAD_ARG_TOKENS: exactly the 15 offload, split and fit spellings', () => {
  assert.deepEqual([...OFFLOAD_ARG_TOKENS].sort(), [
    '-ngl', '--gpu-layers', '--n-gpu-layers', '-ot', '--override-tensor', '-cmoe', '--cpu-moe', '-ncmoe',
    '--n-cpu-moe', '-ts', '--tensor-split', '-sm', '--split-mode', '-fit', '--fit',
  ].sort())
})

test('engineSupportsFit: needs --fit and --fit-target; unprobed is not a --fit engine', () => {
  assert.equal(engineSupportsFit({ flags: ['--fit', '--fit-target'] }), true)
  assert.equal(engineSupportsFit({ flags: ['--fit'] }), false)
  assert.equal(engineSupportsFit({ flags: [] }), false)
  assert.equal(engineSupportsFit({ flags: ['--fit-target'] }), false)
})

test('requestsFit: MoE reads nCpuMoeFit, dense reads nglFit', () => {
  assert.equal(requestsFit({ nCpuMoeFit: true }, { moe: true }), true)
  assert.equal(requestsFit({ nglFit: true }, { moe: true }), false)
  assert.equal(requestsFit({ nglFit: true }, { moe: false }), true)
  assert.equal(requestsFit({ nCpuMoeFit: true }, { moe: false }), false)
})

test('fitTargetMb: headroom alone, none for the spill sentinel or no headroom', () => {
  assert.equal(fitTargetMb(1024), 1024)
  assert.equal(fitTargetMb(375.4), 375)
  assert.equal(fitTargetMb(0), null)
  assert.equal(fitTargetMb(undefined), null)
})

test('fitBlocker: reports reasons in order not-requested, engine, split-mode, tensor-split, extra-args', () => {
  const everyBlocker = profileFor(moeModel, {
    gpu: { ...layerSplit([3, 1]), splitMode: 'row' },
    extraArgs: ['-ot', 'exps=CPU'],
  })
  assert.equal(fitBlocker(everyBlocker, moeModel, { flags: [] }), 'not-requested')
  const requested = { ...everyBlocker, nCpuMoeFit: true }
  assert.equal(fitBlocker(requested, moeModel, { flags: [] }), 'engine')
  assert.equal(fitBlocker(requested, moeModel, { flags: FIT_FLAGS }), 'split-mode')
  const layerSplitOnly = { ...requested, gpu: layerSplit([3, 1]) }
  assert.equal(fitBlocker(layerSplitOnly, moeModel, { flags: FIT_FLAGS }), 'tensor-split')
  const extraArgsOnly = { ...requested, gpu: layerSplit([]) }
  assert.equal(fitBlocker(extraArgsOnly, moeModel, { flags: FIT_FLAGS }), 'extra-args')
  assert.equal(fitBlocker({ ...extraArgsOnly, extraArgs: [] }, moeModel, { flags: FIT_FLAGS }), null)
})

test('fitBlocker: extra args match whole elements only', () => {
  const p = profileFor(moeModel, { ...MOE_FIT, extraArgs: ['-ngl=20', '--no-mmap'] })
  assert.equal(fitBlocker(p, moeModel, { flags: FIT_FLAGS }), null)
})

test('effectiveOffload: MoE fit reports both flags on', () => {
  const p = profileFor(moeModel, MOE_FIT)
  assert.deepEqual(effectiveOffload(p, moeModel, { flags: FIT_FLAGS }), { nglFit: true, nCpuMoeFit: true })
})

test('effectiveOffload: dense fit reports nglFit only (dense never sends --n-cpu-moe)', () => {
  const p = profileFor(denseModel, DENSE_FIT)
  assert.deepEqual(effectiveOffload(p, denseModel, { flags: FIT_FLAGS }), { nglFit: true, nCpuMoeFit: false })
})

test('effectiveOffload: a pinned load reports both flags off', () => {
  const p = profileFor(moeModel, { nglFit: true, nCpuMoeFit: true })
  assert.deepEqual(effectiveOffload(p, moeModel, { flags: [] }), { nglFit: false, nCpuMoeFit: false })
})

test('pinWhereOffloadNumbersSet: a layer that sets ngl pins both flags', () => {
  assert.deepEqual(pinWhereOffloadNumbersSet({ ngl: 20 }), { ngl: 20, nglFit: false, nCpuMoeFit: false })
})

test('pinWhereOffloadNumbersSet: an explicit true beside nCpuMoe stays true', () => {
  assert.deepEqual(pinWhereOffloadNumbersSet({ nCpuMoe: 3, nCpuMoeFit: true }), { nCpuMoe: 3, nglFit: false, nCpuMoeFit: true })
})

test('pinWhereOffloadNumbersSet: a layer with no offload keys is returned as is', () => {
  const layer = { ctx: 4096 }
  assert.equal(pinWhereOffloadNumbersSet(layer), layer)
})

test('pinWhereOffloadNumbersSet: pins from the raw stored layer when the view dropped the numbers', () => {
  assert.deepEqual(pinWhereOffloadNumbersSet({ ctx: 1 }, { ngl: 99 }), { ctx: 1, nglFit: false, nCpuMoeFit: false })
})

test('pinWhereOffloadNumbersSet: never mutates its input', () => {
  const layer: Partial<LoadProfile> = { ngl: 20 }
  const pinned = pinWhereOffloadNumbersSet(layer)
  assert.notEqual(pinned, layer)
  assert.deepEqual(layer, { ngl: 20 })
})

test('withAutoFitOff: turns both fit flags off and keeps the numbers', () => {
  const p = profileFor(moeModel, { nglFit: true, nCpuMoeFit: true })
  const pinned = withAutoFitOff(p)
  assert.equal(pinned.nglFit, false)
  assert.equal(pinned.nCpuMoeFit, false)
  assert.equal(pinned.ngl, 99)
  assert.equal(pinned.nCpuMoe, 10)
  assert.equal(p.nCpuMoeFit, true)
})

test('fullGpuProfile: every layer on the GPU, no experts on the CPU', () => {
  const p = profileFor(moeModel, {})
  assert.deepEqual(
    { ngl: fullGpuProfile(p, { blockCount: 40 }).ngl, nCpuMoe: fullGpuProfile(p, { blockCount: 40 }).nCpuMoe },
    { ngl: 41, nCpuMoe: 0 },
  )
  assert.equal(fullGpuProfile(p, { blockCount: 0 }).ngl, 99)
})

const nvidia: GpuInfo = { name: 'RTX', vramMb: 16000, vendor: 'nvidia' }
const discreteAmd: GpuInfo = { name: 'Radeon', vramMb: 16000, vendor: 'amd' }
const intelIgpu: GpuInfo = { name: 'Intel UHD', vramMb: 2048, vendor: 'intel', unified: true }
const intelArc: GpuInfo = { name: 'Arc A770', vramMb: 16000, vendor: 'intel' }
const amdApu: GpuInfo = { name: 'Radeon 890M', vramMb: 32000, vendor: 'amd', unified: true }
const vegaApu = (name: string): GpuInfo => ({ name, vramMb: 2048, vendor: 'amd' })
const mali: GpuInfo = { name: 'Mali-G715', vramMb: 8000, vendor: 'arm', unified: true }
const appleSilicon: GpuInfo = { name: 'Apple M3', vramMb: 24000, vendor: 'apple', unified: true }
const unknownGpu: GpuInfo = { name: 'Mystery', vramMb: 8000, vendor: 'unknown' }

const host = (os: string, gpus: GpuInfo[]) => ({ os, gpus })

const FIT_BY_DEFAULT_HOSTS = [
  { name: 'Windows with one NVIDIA card', sys: host('win32/x64', [nvidia]) },
  { name: 'Linux with one discrete AMD card', sys: host('linux/x64', [discreteAmd]) },
  { name: 'Windows with NVIDIA beside an Intel iGPU', sys: host('win32/x64', [nvidia, intelIgpu]) },
  { name: 'Linux with NVIDIA and discrete AMD', sys: host('linux/x64', [nvidia, discreteAmd]) },
  { name: 'Windows with NVIDIA beside a Ryzen Vega iGPU', sys: host('win32/x64', [nvidia, vegaApu('AMD Radeon(TM) Vega 8 Graphics')]) },
]

const PINNED_DEFAULT_HOSTS = [
  { name: 'Android with a Mali GPU (bundled Vulkan llama-server)', sys: host('android/arm64', [mali]) },
  { name: 'Android with a GPU not marked unified', sys: host('android/arm64', [{ ...mali, unified: undefined }]) },
  { name: 'macOS on Apple Silicon', sys: host('darwin/arm64', [appleSilicon]) },
  { name: 'Linux with only an AMD APU', sys: host('linux/x64', [amdApu]) },
  { name: 'Windows with only an Intel iGPU', sys: host('win32/x64', [intelIgpu]) },
  { name: 'Linux with a discrete Intel Arc', sys: host('linux/x64', [intelArc]) },
  { name: 'Windows with NVIDIA and a discrete Intel Arc', sys: host('win32/x64', [nvidia, intelArc]) },
  { name: 'Linux with an unknown vendor', sys: host('linux/x64', [unknownGpu]) },
  { name: 'Windows with no GPU', sys: host('win32/x64', []) },
  { name: 'Linux with no GPU', sys: host('linux/x64', []) },
  { name: 'macOS with no GPU', sys: host('darwin/x64', []) },
]

const RYZEN_VEGA_NAMES = [
  'AMD Radeon(TM) Vega 8 Graphics',
  'AMD Radeon Vega 8 Mobile Graphics',
  'AMD Radeon RX Vega 11 Graphics',
  'Raven Ridge [Radeon Vega Series / Radeon Vega Mobile Series]',
  'Picasso/Raven 2 [Radeon Vega Series / Radeon Vega Mobile Series]',
  'Renoir [Radeon Vega Series / Radeon Vega Mobile Series]',
  'Cezanne [Radeon Vega Series / Radeon Vega Mobile Series]',
  'Lucienne',
  'Barcelo',
]

const SEPARATE_VEGA_NAMES = [
  'Radeon RX Vega 56',
  'Vega 10 XL/XT [Radeon RX Vega 56/64]',
  'Vega 10 XTX [Radeon Vega Frontier Edition]',
  'Vega 20 [Radeon VII]',
  'Vega 12 [Radeon Pro Vega 20]',
  'Polaris 22 XT [Radeon RX Vega M GH]',
]

for (const os of ['win32/x64', 'linux/x64']) {
  for (const name of RYZEN_VEGA_NAMES) {
    test(`fitByDefaultHost: false for the Ryzen GPU ${name} on ${os}`, () => {
      assert.equal(fitByDefaultHost(host(os, [vegaApu(name)])), false)
    })
  }
  for (const name of SEPARATE_VEGA_NAMES) {
    test(`fitByDefaultHost: true for the separate card ${name} on ${os}`, () => {
      assert.equal(fitByDefaultHost(host(os, [{ ...discreteAmd, name }])), true)
    })
  }
}

for (const h of FIT_BY_DEFAULT_HOSTS) {
  test(`fitByDefaultHost: true for ${h.name}`, () => {
    assert.equal(fitByDefaultHost(h.sys), true)
  })
}

for (const h of PINNED_DEFAULT_HOSTS) {
  test(`fitByDefaultHost: false for ${h.name}`, () => {
    assert.equal(fitByDefaultHost(h.sys), false)
  })
}

test('explicitFit: MoE reads nCpuMoeFit and ignores nglFit', () => {
  assert.equal(explicitFit({ moe: true }, { nCpuMoeFit: false, nglFit: true }), false)
})

test('explicitFit: dense reads nglFit and ignores nCpuMoeFit', () => {
  assert.equal(explicitFit({ moe: false }, { nglFit: true, nCpuMoeFit: false }), true)
})

test('explicitFit: a later layer (base) beats an earlier one (saved)', () => {
  assert.equal(explicitFit({ moe: true }, { nCpuMoeFit: false }, { nCpuMoeFit: true }), true)
})

test('explicitFit: an earlier layer answers when the later one is silent', () => {
  assert.equal(explicitFit({ moe: true }, { nCpuMoeFit: false }, { ctx: 4096 }, undefined), false)
})

test('explicitFit: a layer that only sets ngl is not a choice', () => {
  assert.equal(explicitFit({ moe: true }, { ngl: 99 }), undefined)
})

test('explicitFit: a non-boolean value is not a choice', () => {
  const stringly = { nCpuMoeFit: 'true' } as unknown as Partial<LoadProfile>
  assert.equal(explicitFit({ moe: true }, stringly), undefined)
})

test('explicitFit: no layers means no choice', () => {
  assert.equal(explicitFit({ moe: true }), undefined)
})

test('the web copy of the plan table and its fixtures is identical to this one', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const [daemon, web] = [join(here, 'offload.test.ts'), join(here, '..', '..', 'web', 'src', 'lib', 'offload.test.ts')]
    .map((path) => planTableSource(readFileSync(path, 'utf8')))
  assert.ok(daemon.includes('MoE fit on a --fit engine'), 'the slice holds the table')
  assert.equal(web, daemon)
})

/** From the flags the rows use to the table's closing bracket, comments aside. */
function planTableSource(source: string): string {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const start = lines.findIndex((l) => l.startsWith('const FIT_FLAGS'))
  const end = lines.indexOf(']', lines.findIndex((l) => l.startsWith('const PLAN_CASES')))
  return lines.slice(start, end + 1).filter((l) => !l.startsWith('//')).join('\n')
}
