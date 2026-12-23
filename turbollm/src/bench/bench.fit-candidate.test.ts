// Auto-tune measures llama.cpp's own fit as one candidate, then its usual offload searches with the fit off, and keeps
// whichever answers faster (plan task 5, ADR-190 Decision 3 superseded). The fit candidate is skipped when the user
// explicitly turned Auto-fit off for the model, and on hosts outside fitByDefaultHost unless they explicitly turned it
// on. The run is driven through start() with the searches stubbed, so the real machine's GPUs do not matter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { BenchRunner, fitCandidate, fitCompatibleGpu, tunedSaveProfile, type BenchCandidate } from './bench'
import { ConfigStore, getModelProfile, setModelProfile, type Engine } from '../config/config'
import { automaticProfile, defaultGpu, deriveDefault, legacySeedProfile, profileToArgs, resolveProfile, type GpuProfile, type LoadProfile } from '../models/profile'
import type { ModelEntry } from '../models/scanner'
import type { GpuInfo, SysInfo } from '../sysinfo/sysinfo'
import { tmpDir } from '../test-support/tmp'

const FIT_CAPS: Engine['capabilities'] = { kvTypes: ['f16'], flags: ['--fit', '--fit-target', '--parallel', '--n-cpu-moe'] }
const ENGINE = { id: 'cuda', name: 'llama.cpp CUDA', kind: 'llama-server', binPath: '/e/llama-server', version: 'b1', capabilities: FIT_CAPS }

const DENSE: ModelEntry = {
  key: 'd|q4|1', name: 'd', path: '/models/d.gguf', dir: '/models', format: 'gguf',
  sizeBytes: 4_000_000_000, sizeLabel: '4 GB', arch: 'llama', quant: 'Q4_K_M',
  nativeCtx: 8192, blockCount: 32, headCountKv: 8, headDim: 0, moe: false, expertCount: 0,
  nextnLayers: 0, vision: false, audio: false, mmprojPath: null, mmprojSizeBytes: 0, perLayerEmbdBytes: 0, hasChatTemplate: true, reasoningEffort: false, embedding: false,
  incomplete: false, parseError: null, loaded: false, hasProfile: false,
  benchTps: null, mtime: '',
}
const MOE: ModelEntry = { ...DENSE, key: 'm|q4|1', name: 'm', moe: true, expertCount: 8 }

const nvidia: GpuInfo = { name: 'RTX', vramMb: 16000, vendor: 'nvidia' }
const host = (os: string, gpus: GpuInfo[]): SysInfo => ({ os, cpu: 'test', cores: 16, ramMB: 64000, gpus })
const WIN_NVIDIA = host('win32/x64', [nvidia])
const MAC = host('darwin/arm64', [{ name: 'Apple M3', vramMb: 24000, vendor: 'apple', unified: true }])
const ANDROID = host('android/arm64', [{ name: 'Mali', vramMb: 8000, vendor: 'arm', unified: true }])
const AMD_APU = host('linux/x64', [{ name: 'Radeon 890M', vramMb: 32000, vendor: 'amd', unified: true }])
const CPU_ONLY = host('win32/x64', [])

const resolvedFor = (m: ModelEntry, over: Partial<LoadProfile> = {}): LoadProfile => ({ ...deriveDefault(m, WIN_NVIDIA), ...over })
const rowSplit: GpuProfile = { ...defaultGpu(), splitMode: 'row' }
const oneCard: GpuProfile = { ...defaultGpu(), splitMode: 'none', mainGpu: 1 }

type Found = { cand: BenchCandidate; profile: LoadProfile }

function measured(p: LoadProfile, label: string, timing: { ttftMs: number; tps: number }, spill: { spillMb: number | null; vramAbsMb: number | null } = { spillMb: null, vramAbsMb: 9000 }): Found {
  const cand: BenchCandidate = {
    label,
    params: { ctx: p.ctx, ngl: p.ngl, nCpuMoe: p.nCpuMoe, parallel: 1, kvTypeK: 'f16', flashAttn: 'auto' },
    outcome: 'ok', tps: timing.tps, prefillTps: 900, ttftMs: timing.ttftMs, vramMb: 3000, ...spill,
  }
  return { cand, profile: p }
}

/** The private surface these tests drive or stub. */
interface RunnerInternals {
  fitCandidateRun: (entry: ModelEntry, sys: SysInfo, resolved: LoadProfile, caps: Engine['capabilities'], results: BenchCandidate[], explicit: boolean | undefined) => Promise<Found | null>
  benchAt: (entry: ModelEntry, sys: SysInfo, p: LoadProfile, caps: Engine['capabilities'], results: BenchCandidate[], label: string) => Promise<Found | null>
  probeVram: (...a: unknown[]) => Promise<{ outcome: 'ok' | 'oom'; vramAbsMb: number | null; spillMb: number | null }>
  settleGpu: (...a: unknown[]) => Promise<void>
  denseSearch: (entry: ModelEntry, sys: SysInfo, base: LoadProfile, ...rest: unknown[]) => Promise<Found | null>
  moeSearch: (entry: ModelEntry, sys: SysInfo, base: LoadProfile, ...rest: unknown[]) => Promise<Found | null>
  extractCardSampling: (...a: unknown[]) => Promise<undefined>
  runLog: { step: string }[]
  deadline: number
}

function harness() {
  const store = ConfigStore.load(join(tmpDir('tllm-bench-fit-'), 'config.json'))
  const manager = {
    start: async (_opts: unknown, hooks?: { beforeStart?: () => Promise<void> }) => { await hooks?.beforeStart?.() },
    stopAndWait: async () => {},
    stop: () => {},
    status: () => ({ state: 'stopped', err: null, model: null }),
    logPath: () => null,
    target: () => null,
  }
  const models = [DENSE, MOE]
  const scanner = { get: (key: string) => models.find((m) => m.key === key), list: () => ({ models, scanning: false, lastScanAt: 't' }) }
  const registry = { active: () => ENGINE }
  const bench = new BenchRunner(manager as never, store, scanner as never, registry as never, 'test', {} as never)
  const r = bench as unknown as RunnerInternals
  r.extractCardSampling = async () => undefined
  const settled = async () => { while (bench.isRunning()) await new Promise((res) => setTimeout(res, 20)) }
  return { store, bench, r, settled }
}

/** A run with both stages stubbed: what each received, and in which order. */
function stubbedRun(fit: (p: LoadProfile) => Found | null, search: (p: LoadProfile) => Found | null) {
  const h = harness()
  const calls: string[] = []
  const fitExplicit: (boolean | undefined)[] = []
  const searchBases: LoadProfile[] = []
  h.r.fitCandidateRun = async (_e, _s, resolved, _c, _r, explicit) => {
    calls.push('fit')
    fitExplicit.push(explicit)
    return fit({ ...resolved, nglFit: true, nCpuMoeFit: true })
  }
  const searchStub = async (_e: ModelEntry, _s: SysInfo, base: LoadProfile) => {
    calls.push('search')
    searchBases.push(base)
    return search(base)
  }
  h.r.denseSearch = searchStub
  h.r.moeSearch = searchStub
  return { ...h, calls, fitExplicit, searchBases }
}

const SAME = { ttftMs: 120, tps: 42 }
const FASTER = { ttftMs: 100, tps: 60 }

test('fitCandidate: no candidate on a box with no GPU', () => {
  assert.equal(fitCandidate(resolvedFor(MOE), MOE, FIT_CAPS, CPU_ONLY, undefined), null)
})

test('fitCandidate: no candidate on an engine that did not probe --fit', () => {
  assert.equal(fitCandidate(resolvedFor(MOE), MOE, { kvTypes: [], flags: [] }, WIN_NVIDIA, undefined), null)
})

test('fitCandidate: no candidate when extra args pin the offload', () => {
  assert.equal(fitCandidate(resolvedFor(MOE, { extraArgs: ['-ot', 'exps=CPU'] }), MOE, FIT_CAPS, WIN_NVIDIA, undefined), null)
})

test('fitCandidate: a row split or a pinned tensor split becomes the default gpu block', () => {
  assert.deepEqual(fitCandidate(resolvedFor(MOE, { gpu: rowSplit }), MOE, FIT_CAPS, WIN_NVIDIA, undefined)?.gpu, defaultGpu())
  const pinned = { ...defaultGpu(), tensorSplit: [3, 1] }
  assert.deepEqual(fitCandidate(resolvedFor(MOE, { gpu: pinned }), MOE, FIT_CAPS, WIN_NVIDIA, undefined)?.gpu, defaultGpu())
})

test('fitCandidate: one pinned card (split none) is kept, with its card', () => {
  assert.deepEqual(fitCandidate(resolvedFor(MOE, { gpu: oneCard }), MOE, FIT_CAPS, WIN_NVIDIA, undefined)?.gpu, oneCard)
})

test('fitCandidate: both fit flags are forced on, even when the resolved profile had them off', () => {
  const c = fitCandidate(resolvedFor(MOE, { nglFit: false, nCpuMoeFit: false }), MOE, FIT_CAPS, WIN_NVIDIA, undefined)
  assert.equal(c?.nglFit, true)
  assert.equal(c?.nCpuMoeFit, true)
})

test('fitCandidate: an explicit Auto-fit off is respected on a fit-by-default host', () => {
  assert.equal(fitCandidate(resolvedFor(MOE), MOE, FIT_CAPS, WIN_NVIDIA, false), null)
})

test('fitCandidate: with no explicit choice, only fit-by-default hosts get the candidate', () => {
  assert.notEqual(fitCandidate(resolvedFor(MOE), MOE, FIT_CAPS, WIN_NVIDIA, undefined), null)
  for (const sys of [MAC, ANDROID, AMD_APU]) {
    assert.equal(fitCandidate(resolvedFor(MOE), MOE, FIT_CAPS, sys, undefined), null, sys.os)
  }
})

test('fitCandidate: an explicit Auto-fit on gets the candidate on every host', () => {
  for (const sys of [WIN_NVIDIA, MAC, ANDROID, AMD_APU]) {
    assert.notEqual(fitCandidate(resolvedFor(MOE), MOE, FIT_CAPS, sys, true), null, sys.os)
  }
})

test('fitCompatibleGpu: keeps split none, otherwise the default block', () => {
  assert.deepEqual(fitCompatibleGpu(oneCard), oneCard)
  assert.deepEqual(fitCompatibleGpu(rowSplit), defaultGpu())
})

test('fitCandidateRun: a fit that does not spill is returned, measured under the llama.cpp label', async () => {
  const h = harness()
  const labels: string[] = []
  h.r.benchAt = async (_e, _s, p, _c, _r, label) => { labels.push(label); return measured(p, label, SAME) }
  const found = await h.r.fitCandidateRun(MOE, WIN_NVIDIA, resolvedFor(MOE), FIT_CAPS, [], undefined)
  assert.equal(found?.profile.nCpuMoeFit, true)
  assert.deepEqual(labels, ['auto-fit (llama.cpp)'])
})

test('fitCandidateRun: a fit that spills on a nearly full card is not eligible', async () => {
  const h = harness()
  h.r.benchAt = async (_e, _s, p, _c, _r, label) => measured(p, label, SAME, { spillMb: 2000, vramAbsMb: 15990 })
  assert.equal(await h.r.fitCandidateRun(MOE, WIN_NVIDIA, resolvedFor(MOE), FIT_CAPS, [], undefined), null)
  assert.ok(h.r.runLog.some((e) => e.step.startsWith('auto-fit spilled 2000 MB')))
})

test('fitCandidateRun: a fit that failed to measure is no candidate', async () => {
  const h = harness()
  h.r.benchAt = async () => null
  assert.equal(await h.r.fitCandidateRun(MOE, WIN_NVIDIA, resolvedFor(MOE), FIT_CAPS, [], undefined), null)
})

test('fitCandidateRun: an explicit Auto-fit off measures nothing and says so', async () => {
  const h = harness()
  let measuredCount = 0
  h.r.benchAt = async () => { measuredCount++; return null }
  assert.equal(await h.r.fitCandidateRun(MOE, WIN_NVIDIA, resolvedFor(MOE), FIT_CAPS, [], false), null)
  assert.equal(measuredCount, 0)
  assert.ok(h.r.runLog.some((e) => e.step.startsWith('auto-fit off for this model')))
})

test('run: the fit is measured before the search, and the search runs with the fit off', async () => {
  const h = stubbedRun((p) => measured(p, 'fit', SAME), (p) => measured(p, 'search', SAME))
  h.bench.start(MOE.key)
  await h.settled()
  assert.deepEqual(h.calls.slice(0, 2), ['fit', 'search'])
  assert.equal(h.searchBases[0].nglFit, false)
  assert.equal(h.searchBases[0].nCpuMoeFit, false)
})

test('run: a tie keeps the fit, and Save writes the fit shape', async () => {
  const h = stubbedRun((p) => measured(p, 'fit', SAME), (p) => measured({ ...p, nCpuMoe: 7 }, 'search', SAME))
  h.bench.start(MOE.key)
  await h.settled()
  assert.equal(h.bench.saveResult(), true)
  const saved = getModelProfile(h.store.snapshot(), MOE.key, 'cuda') as Partial<LoadProfile>
  assert.equal(saved.nglFit, true)
  assert.equal(saved.nCpuMoeFit, true)
  assert.equal('ngl' in saved || 'nCpuMoe' in saved, false)
})

test('run: a strictly faster search winner is saved pinned, with no fit keys', async () => {
  const h = stubbedRun((p) => measured(p, 'fit', SAME), (p) => measured({ ...p, nCpuMoe: 7 }, 'search', FASTER))
  h.bench.start(MOE.key)
  await h.settled()
  assert.equal(h.bench.saveResult(), true)
  const saved = getModelProfile(h.store.snapshot(), MOE.key, 'cuda') as Partial<LoadProfile>
  assert.equal(saved.nCpuMoe, 7)
  assert.equal(typeof saved.ngl, 'number')
  assert.equal('nglFit' in saved || 'nCpuMoeFit' in saved, false)
})

test('run: a saved explicit Auto-fit off reaches the fit stage as an explicit false', async () => {
  const h = stubbedRun(() => null, (p) => measured(p, 'search', SAME))
  h.store.update((c) => setModelProfile(c, MOE.key, 'cuda', { nCpuMoeFit: false, userSetOnly: true }))
  h.bench.start(MOE.key)
  await h.settled()
  assert.deepEqual(h.fitExplicit, [false])
})

test('run: a requested Auto-fit off reaches the fit stage as an explicit false', async () => {
  const h = stubbedRun(() => null, (p) => measured(p, 'search', SAME))
  h.bench.start(MOE.key, { nCpuMoeFit: false })
  await h.settled()
  assert.deepEqual(h.fitExplicit, [false])
})

test('run: no saved profile and no request means no explicit choice', async () => {
  const h = stubbedRun(() => null, (p) => measured(p, 'search', SAME))
  h.bench.start(MOE.key)
  await h.settled()
  assert.deepEqual(h.fitExplicit, [undefined])
})

test('run: a saved offload number is an inferred pin, not an explicit choice', async () => {
  const h = stubbedRun(() => null, (p) => measured(p, 'search', SAME))
  h.store.update((c) => setModelProfile(c, MOE.key, 'cuda', { nCpuMoe: 3, userSetOnly: true }))
  h.bench.start(MOE.key)
  await h.settled()
  assert.deepEqual(h.fitExplicit, [undefined])
})

test('run: an old whole profile and the dialog\'s base with its numbers are no explicit choice', async () => {
  const h = stubbedRun(() => null, (p) => measured(p, 'search', SAME))
  const oldWhole = { ...legacySeedProfile(MOE, WIN_NVIDIA), ctx: 4096 }
  h.store.update((c) => setModelProfile(c, MOE.key, 'cuda', oldWhole))
  h.bench.start(MOE.key, { ctx: 4096, ngl: oldWhole.ngl, nCpuMoe: oldWhole.nCpuMoe, userSetOnly: true })
  await h.settled()
  assert.deepEqual(h.fitExplicit, [undefined])
})

// A NextN/MTP model pins about 594 MB of host memory at any offload (spill.ts). The fit packs the card up to the headroom,
// so its reading alone looks like a spill; only the searches' roomy probes show that the memory is a fixed cost.
const CARD_16303 = host('win32/x64', [{ ...nvidia, vramMb: 16303 }])
const PINNED_MB = 594
const NEARLY_FULL_MB = 15928

/** The real fit stage and searches, on one 16,303 MB card whatever this machine has. */
function oneCardHarness() {
  const h = harness()
  const { fitCandidateRun, denseSearch, moeSearch } = h.r
  h.r.fitCandidateRun = (entry, _sys, ...rest) => fitCandidateRun.call(h.bench, entry, CARD_16303, ...rest)
  h.r.denseSearch = (entry, _sys, ...rest) => denseSearch.call(h.bench, entry, CARD_16303, ...rest)
  h.r.moeSearch = (entry, _sys, ...rest) => moeSearch.call(h.bench, entry, CARD_16303, ...rest)
  h.r.settleGpu = async () => {}
  return h
}

/** A run on that card: the fit measured with `fitSpillMb` on a nearly full card, then the real search,
 *  whose probes have room to spare and read `probeSpillMb` (null: no reading, so no floor is learned). */
async function runWithSpillingFit(o: { fitSpillMb: number; probeSpillMb: number | null; fitTiming: { ttftMs: number; tps: number }; entry?: ModelEntry }, h = oneCardHarness()) {
  const entry = o.entry ?? DENSE
  h.r.probeVram = async () => ({ outcome: 'ok', vramAbsMb: 9000, spillMb: o.probeSpillMb })
  const measuredLabels: string[] = []
  h.r.benchAt = async (_e, _s, p, _c, _r, label) => {
    measuredLabels.push(label)
    return label.startsWith('auto-fit')
      ? measured(p, label, o.fitTiming, { spillMb: o.fitSpillMb, vramAbsMb: NEARLY_FULL_MB })
      : measured(p, label, SAME, { spillMb: o.probeSpillMb, vramAbsMb: 9000 })
  }
  h.bench.start(entry.key)
  await h.settled()
  assert.equal(h.bench.saveResult(), true)
  const saved = getModelProfile(h.store.snapshot(), entry.key, 'cuda') as Partial<LoadProfile>
  return { measuredLabels, fitWon: saved.nglFit === true, bestTps: h.bench.status().bestTps }
}

for (const entry of [DENSE, MOE]) {
  test(`run: a fit that holds only the memory the searches measured as fixed is eligible, and wins when faster (${entry.moe ? 'MoE' : 'dense'})`, async () => {
    const r = await runWithSpillingFit({ fitSpillMb: PINNED_MB, probeSpillMb: PINNED_MB, fitTiming: FASTER, entry })
    assert.equal(r.measuredLabels[0], 'auto-fit (llama.cpp)', 'the fit is still measured first')
    assert.equal(r.fitWon, true)
    assert.equal(r.bestTps, FASTER.tps)
  })
}

test('run: such a fit keeps a tie, and loses to a faster search winner', async () => {
  assert.equal((await runWithSpillingFit({ fitSpillMb: PINNED_MB, probeSpillMb: PINNED_MB, fitTiming: SAME })).fitWon, true)
  const slower = { ttftMs: 200, tps: 20 }
  assert.equal((await runWithSpillingFit({ fitSpillMb: PINNED_MB, probeSpillMb: PINNED_MB, fitTiming: slower })).fitWon, false)
})

test('run: a fit that spilled 2,000 MB stays out, however fast, with a 594 MB floor learned', async () => {
  assert.equal((await runWithSpillingFit({ fitSpillMb: 2000, probeSpillMb: PINNED_MB, fitTiming: FASTER })).fitWon, false)
})

test('run: with no floor learned a 594 MB reading on a nearly full card counts as a spill', async () => {
  assert.equal((await runWithSpillingFit({ fitSpillMb: PINNED_MB, probeSpillMb: null, fitTiming: FASTER })).fitWon, false)
})

test('run: a floor learned in one run does not judge the next run\'s fit', async () => {
  const h = oneCardHarness()
  const fit = { fitSpillMb: PINNED_MB, fitTiming: FASTER }
  assert.equal((await runWithSpillingFit({ ...fit, probeSpillMb: PINNED_MB }, h)).fitWon, true)
  assert.equal((await runWithSpillingFit({ ...fit, probeSpillMb: null }, h)).fitWon, false)
})

const AUTO = deriveDefault(MOE, WIN_NVIDIA)

test('tunedSaveProfile: a fit winner saves both flags on and no offload numbers', () => {
  const winner = { ...AUTO, nglFit: true, nCpuMoeFit: true }
  const saved = tunedSaveProfile({ ngl: 20, nCpuMoe: 3, flashAttn: 'on' }, winner, MOE, AUTO, {})
  assert.equal('ngl' in saved || 'nCpuMoe' in saved, false)
  assert.equal(saved.nglFit, true)
  assert.equal(saved.nCpuMoeFit, true)
  assert.equal(saved.flashAttn, 'on')
  assert.equal(saved.userSetOnly, true)
})

test('tunedSaveProfile: a pinned winner saves its numbers and no fit keys the user did not set', () => {
  const winner = { ...AUTO, ngl: 99, nCpuMoe: 7, nglFit: false, nCpuMoeFit: false }
  const saved = tunedSaveProfile({}, winner, MOE, AUTO, {})
  assert.equal(saved.ngl, 99)
  assert.equal(saved.nCpuMoe, 7)
  assert.equal('nglFit' in saved || 'nCpuMoeFit' in saved, false)
  assert.equal(saved.userSetOnly, true)
})

test('tunedSaveProfile: a pinned winner drops a user Auto-fit on and keeps a user Auto-fit off', () => {
  const winner = { ...AUTO, ngl: 99, nCpuMoe: 7, nglFit: false, nCpuMoeFit: false }
  assert.equal('nCpuMoeFit' in tunedSaveProfile({ nCpuMoeFit: true }, winner, MOE, AUTO, {}), false)
  assert.equal(tunedSaveProfile({ nCpuMoeFit: false }, winner, MOE, AUTO, {}).nCpuMoeFit, false)
})

test('tunedSaveProfile: the gpu block is saved only when it differs from the automatic one', () => {
  const pinned = { ...AUTO, nglFit: false, nCpuMoeFit: false }
  assert.equal('gpu' in tunedSaveProfile({}, pinned, MOE, AUTO, {}), false)
  assert.deepEqual(tunedSaveProfile({}, { ...pinned, gpu: oneCard }, MOE, AUTO, {}).gpu, oneCard)
  assert.deepEqual(tunedSaveProfile({}, { ...pinned, nglFit: true, nCpuMoeFit: true, gpu: oneCard }, MOE, AUTO, {}).gpu, oneCard)
})

const TWO_CARDS = host('win32/x64', [nvidia, nvidia])

const USER_SPLITS: [string, GpuProfile][] = [
  ['a tensor split', { ...defaultGpu(), tensorSplit: [3, 1] }],
  ['a row split', rowSplit],
  ['one pinned card', oneCard],
]

for (const [name, gpu] of USER_SPLITS) {
  test(`tunedSaveProfile: a fit win on a model where the user set ${name} loads as it was measured`, () => {
    const argvOf = (p: LoadProfile) => profileToArgs(p, MOE, FIT_CAPS, 16, TWO_CARDS, undefined, { headroomMb: 1024 })
    const winner = fitCandidate(resolveProfile(MOE, TWO_CARDS, { gpu, userSetOnly: true }), MOE, FIT_CAPS, TWO_CARDS, undefined)!
    const saved = tunedSaveProfile({ gpu }, winner, MOE, automaticProfile(MOE, TWO_CARDS), {})
    assert.ok(argvOf(winner).includes('--fit-target'))
    assert.deepEqual(argvOf(resolveProfile(MOE, TWO_CARDS, saved)), argvOf(winner))
  })
}

test('tunedSaveProfile: sampling is saved only when non-empty', () => {
  const pinned = { ...AUTO, nglFit: false, nCpuMoeFit: false }
  assert.equal('sampling' in tunedSaveProfile({}, pinned, MOE, AUTO, {}), false)
  assert.deepEqual(tunedSaveProfile({}, pinned, MOE, AUTO, { temp: 0.6 }).sampling, { temp: 0.6 })
})

function probedSearch() {
  const h = harness()
  let probes = 0
  h.r.probeVram = async () => { probes++; return { outcome: 'oom', vramAbsMb: null, spillMb: null } }
  h.r.settleGpu = async () => {}
  h.r.benchAt = async () => null
  h.r.deadline = Date.now() + 60_000
  return { h, probes: () => probes }
}

test('denseSearch: a base with Auto-fit on runs the probe phase, no short-circuit', async () => {
  const { h, probes } = probedSearch()
  await h.r.denseSearch(DENSE, WIN_NVIDIA, { ...resolvedFor(DENSE), nglFit: true }, FIT_CAPS, [], 1024)
  assert.ok(probes() > 0)
})

test('moeSearch: a base with Auto-fit on runs the probe phase, no short-circuit', async () => {
  const { h, probes } = probedSearch()
  await h.r.moeSearch(MOE, WIN_NVIDIA, { ...resolvedFor(MOE), nCpuMoeFit: true }, FIT_CAPS, [], 1024)
  assert.ok(probes() > 0)
})

test('telemetry: a sweep with no winner reports the pinned search profile, not an Auto-fit load', async () => {
  const h = stubbedRun(() => null, () => null)
  const reported: (LoadProfile | undefined)[] = []
  ;(h.bench as unknown as { reportFirstLoad: (o: string, r?: string, c?: { profile: LoadProfile }) => void }).reportFirstLoad = (_o, _r, c) => { reported.push(c?.profile) }
  h.bench.start(MOE.key, { nCpuMoeFit: true })
  await h.settled()
  assert.equal(reported.length, 1)
  assert.equal(reported[0]?.nglFit, false)
  assert.equal(reported[0]?.nCpuMoeFit, false)
})
