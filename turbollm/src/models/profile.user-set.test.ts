// A saved profile holds only what the user set. The model dialog used to save its whole draft, seeded from the resolved
// profile, so the built-in defaults it held (context 8192, GPU layers 99, the llama.cpp sampling 0.8/0.95/40/0.05)
// became the user's choice the first time anything was saved. What the dialog, presets and auto-tune save now is marked
// userSetOnly; what an earlier build saved is read field by field against the automatic profile (userSetProfile).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automaticProfile, configuredCtx, deriveDefault, legacySeedProfile, mergeUserSet, profileToArgs, resolveProfile, userSetProfile, type LoadProfile } from './profile'
import { defaultConfig, setModelProfile } from '../config/config'
import type { ModelEntry } from './scanner'
import type { SysInfo } from '../sysinfo/sysinfo'

function model(over: Partial<ModelEntry> = {}): ModelEntry {
  return {
    key: 'm|q4|1', name: 'm', path: '/models/m.gguf', dir: '/models', format: 'gguf',
    sizeBytes: 8_000_000_000, sizeLabel: '8 GB', arch: 'llama', quant: 'Q4_K_M',
    nativeCtx: 32768, blockCount: 32, headCountKv: 8, headDim: 0, moe: false, expertCount: 0,
    nextnLayers: 0, vision: false, audio: false, mmprojPath: null, mmprojSizeBytes: 0, perLayerEmbdBytes: 0, hasChatTemplate: true, reasoningEffort: false, embedding: false,
    incomplete: false, parseError: null, loaded: false, hasProfile: false,
    benchTps: null, mtime: '', ...over,
  }
}

const SYS: SysInfo = { os: 'linux/x64', cpu: 'test', cores: 8, ramMB: 32000, gpus: [{ name: 'gpu0', vramMb: 16000, vendor: 'nvidia' }] }
const DEFAULTS = { ctx: 8192, ngl: 99, imageMaxTokens: 0, maxTokens: 0 }

test('a profile an earlier build saved whole keeps what differs from the automatic profile, and its offload numbers', () => {
  const auto = automaticProfile(model(), SYS, DEFAULTS)
  // What the old dialog stored after the user changed only Flash attention and Temperature.
  const whole: LoadProfile = { ...legacySeedProfile(model(), SYS, DEFAULTS, auto), flashAttn: 'off', sampling: { ...auto.sampling, temp: 0.3 }, extraArgs: [] }
  assert.deepEqual(userSetProfile(whole, auto), { ngl: auto.ngl, nCpuMoe: auto.nCpuMoe, flashAttn: 'off', sampling: { temp: 0.3 } })
})

test('a profile marked userSetOnly is the user\'s in every field, a default-equal one included', () => {
  const auto = automaticProfile(model(), SYS, DEFAULTS)
  const mine = { ctx: 8192, sampling: { temp: 0.8 }, userSetOnly: true } as Partial<LoadProfile>
  assert.deepEqual(userSetProfile(mine, auto), { ctx: 8192, sampling: { temp: 0.8 } })
})

test('tunedBy is kept: provenance, not a setting', () => {
  const auto = automaticProfile(model(), SYS, DEFAULTS)
  assert.deepEqual(userSetProfile({ ...legacySeedProfile(model(), SYS, DEFAULTS, auto), ngl: 20, tunedBy: 'bench' }, auto), { ngl: 20, nCpuMoe: auto.nCpuMoe, tunedBy: 'bench' })
})

test('a later Model Defaults change reaches a model saved with only what the user set, as it did not with the whole draft', () => {
  const m = model()
  const before = automaticProfile(m, SYS, DEFAULTS)
  const oldWhole: Partial<LoadProfile> = { ...before, flashAttn: 'off' }
  const mine: Partial<LoadProfile> = { flashAttn: 'off', userSetOnly: true }
  const raised = { ...DEFAULTS, ctx: 16384 }
  assert.equal(resolveProfile(m, SYS, oldWhole, undefined, raised).ctx, 8192, 'the whole draft pinned the context of the day')
  assert.equal(resolveProfile(m, SYS, mine, undefined, raised).ctx, 16384)
  assert.equal(resolveProfile(m, SYS, mine, undefined, raised).flashAttn, 'off')
})

test('the resolved profile never carries the marker', () => {
  const r = resolveProfile(model(), SYS, { userSetOnly: true, ctx: 4096 }, { userSetOnly: true, ngl: 3 }, DEFAULTS)
  assert.equal('userSetOnly' in r, false)
  assert.equal(r.ctx, 4096)
  assert.equal(r.ngl, 3)
})

test('mergeUserSet merges the groups key by key', () => {
  assert.deepEqual(
    mergeUserSet({ ctx: 6000, sampling: { temp: 0.5 } as LoadProfile['sampling'] }, { sampling: { topK: 20 } as LoadProfile['sampling'], ngl: 1 }),
    { ctx: 6000, ngl: 1, sampling: { temp: 0.5, topK: 20 } },
  )
})

test('configuredCtx: the context a model saved without one would load with, not its ceiling', () => {
  const m = model()
  const cfg = defaultConfig()
  assert.equal(configuredCtx(cfg, m, 'e1', SYS), undefined, 'no profile: unknown, as before')
  setModelProfile(cfg, m.key, 'e1', { flashAttn: 'off', userSetOnly: true })
  assert.equal(configuredCtx(cfg, m, 'e1', SYS), 8192)
  setModelProfile(cfg, m.key, 'e1', { ctx: 20000, userSetOnly: true })
  assert.equal(configuredCtx(cfg, m, 'e1', SYS), 20000)
  assert.equal(configuredCtx(cfg, m, '', SYS), undefined)
})

// ── a .litertlm's context: its own default unless the user set one ─────────────────────────────

const qwen3 = (): ModelEntry => model({
  key: 'qwen3|?|1', name: 'Qwen3', path: '/models/Qwen3-0.6B_dynamic.litertlm', format: 'litertlm', arch: 'litertlm',
  nativeCtx: 32770, ctxDynamic: true, defaultCtx: 4096, blockCount: 0, headCountKv: 0,
})

test('a .litertlm\'s automatic context is its own default; Settings > Model Defaults applies only once the user changed it', () => {
  assert.equal(automaticProfile(qwen3(), SYS, DEFAULTS).ctx, 4096)
  assert.equal(automaticProfile(qwen3(), SYS, { ...DEFAULTS, ctx: 16384 }).ctx, 16384)
  assert.equal(automaticProfile(qwen3(), SYS, { ...DEFAULTS, ctx: 65536 }).ctx, 32770, 'never past the longest it takes')
  assert.equal(automaticProfile(model({ format: 'litertlm', nativeCtx: 0 }), SYS, DEFAULTS).ctx, 4096, 'none declared: the runtime\'s 4096')
  assert.equal(automaticProfile(model(), SYS, DEFAULTS).ctx, 8192, 'a GGUF keeps the Model Defaults context as before')
})

test('an earlier build\'s whole profile for a .litertlm reads the old automatic 8192 as the default it was, not the user\'s', () => {
  const m = qwen3()
  const seed = legacySeedProfile(m, SYS, DEFAULTS)
  assert.equal(seed.ctx, 8192, 'min(Model Defaults 8192, the raw 32771)')
  const oldWhole: Partial<LoadProfile> = { ...seed, litertLm: { backend: 'cpu' } }
  assert.deepEqual(userSetProfile(oldWhole, seed), { ngl: seed.ngl, nCpuMoe: seed.nCpuMoe, litertLm: { backend: 'cpu' } })
  assert.equal(resolveProfile(m, SYS, oldWhole, undefined, DEFAULTS).ctx, 4096)
  // LFM2.5-VL's raw 4099 was its automatic context too.
  const vl = model({ format: 'litertlm', nativeCtx: 4098, ctxDynamic: true, defaultCtx: 4096 })
  assert.equal(legacySeedProfile(vl, SYS, DEFAULTS).ctx, 4099)
  assert.equal(resolveProfile(vl, SYS, { ...legacySeedProfile(vl, SYS, DEFAULTS) }, undefined, DEFAULTS).ctx, 4096)
  // A context the user moved is theirs.
  assert.equal(resolveProfile(m, SYS, { ...seed, ctx: 2048 }, undefined, DEFAULTS).ctx, 2048)
})

// ── a .litertlm's sampling: its own unless the user set some ─────────────────────────────────

test('a .litertlm\'s automatic sampling is its bundle\'s own sampler, else the runtime\'s default, not llama.cpp\'s', () => {
  // What the model dialog and the thread settings show at rest: Qwen3-0.6B's own 0.6 / 0.95 / 20, and for a bundle with
  // none (LFM2.5-230M) what LiteRT-LM samples it with, top_k 1 (greedy). TurboLLM's 0.8 / 0.95 / 40 stood there.
  const own = automaticProfile({ ...qwen3(), sampler: { topK: 20, topP: 0.95, temp: 0.6 } }, SYS, DEFAULTS).sampling
  assert.deepEqual({ temp: own.temp, topP: own.topP, topK: own.topK }, { temp: 0.6, topP: 0.95, topK: 20 })
  const none = automaticProfile(qwen3(), SYS, DEFAULTS).sampling
  assert.deepEqual({ temp: none.temp, topP: none.topP, topK: none.topK }, { temp: 1, topP: 0.95, topK: 1 })
  assert.equal(automaticProfile(model(), SYS, DEFAULTS).sampling.temp, 0.8, 'a GGUF keeps llama.cpp\'s')
})

test('an earlier build\'s whole .litertlm profile holds llama.cpp\'s sampling as the default it was; what the user moved stays', () => {
  const m = { ...qwen3(), sampler: { topK: 20, topP: 0.95, temp: 0.6 } }
  const seed = legacySeedProfile(m, SYS, DEFAULTS)
  assert.equal(seed.sampling.temp, 0.8, 'the old dialog seeded 0.8 / 0.95 / 40 / 0.05')
  assert.deepEqual(userSetProfile({ ...seed, litertLm: { backend: 'cpu' } }, seed), { ngl: seed.ngl, nCpuMoe: seed.nCpuMoe, litertLm: { backend: 'cpu' } })
  const resolved = resolveProfile(m, SYS, { ...seed }, undefined, DEFAULTS).sampling
  assert.deepEqual({ temp: resolved.temp, topP: resolved.topP, topK: resolved.topK }, { temp: 0.6, topP: 0.95, topK: 20 })
  const moved = resolveProfile(m, SYS, { ...seed, sampling: { ...seed.sampling, temp: 0.3 } }, undefined, DEFAULTS).sampling
  assert.deepEqual({ temp: moved.temp, topP: moved.topP, topK: moved.topK }, { temp: 0.3, topP: 0.95, topK: 20 })
})

// Offload (ADR-190, plan task 2): a layer that sets an offload number reads as pinned when the profile is resolved, an
// old whole draft keeps its stored fit choice, and no view ever carries an inferred fit key.

const moe = () => model({ moe: true, expertCount: 8 })
const withoutFitKeys = ({ nglFit: _ngl, nCpuMoeFit: _moe, ...rest }: Partial<LoadProfile>) => rest
const fitAuto = (): LoadProfile => ({ ...deriveDefault(moe(), SYS), nglFit: true, nCpuMoeFit: true })
const fitSeed = () => withoutFitKeys(fitAuto()) as LoadProfile
const fitKeysOf = (p: Partial<LoadProfile> | undefined) => ({ nglFit: p?.nglFit, nCpuMoeFit: p?.nCpuMoeFit })

test('offload view (a): an old whole draft keeps its offload numbers, equal to the seed or not, and gets no fit keys', () => {
  const seed = fitSeed()
  const sameAsAuto = userSetProfile({ ...seed, ngl: 99, nCpuMoe: seed.nCpuMoe }, seed)
  assert.deepEqual(fitKeysOf(sameAsAuto), { nglFit: undefined, nCpuMoeFit: undefined })
  assert.deepEqual({ ngl: sameAsAuto?.ngl, nCpuMoe: sameAsAuto?.nCpuMoe }, { ngl: 99, nCpuMoe: seed.nCpuMoe })
  const moved = userSetProfile({ ...seed, ngl: 99, nCpuMoe: seed.nCpuMoe + 3 }, seed)
  assert.equal(moved?.nCpuMoe, seed.nCpuMoe + 3)
  assert.deepEqual(fitKeysOf(moved), { nglFit: undefined, nCpuMoeFit: undefined })
})

test('offload view (a′): an old whole draft keeps a stored Auto-fit off', () => {
  const seed = fitSeed()
  assert.equal(userSetProfile({ ...seed, nCpuMoeFit: false }, seed)?.nCpuMoeFit, false)
})

test('offload view (a″): an old whole draft keeps a stored Auto-fit on, even when it equals the automatic profile', () => {
  assert.equal(userSetProfile({ ...fitSeed(), nCpuMoeFit: true }, fitSeed())?.nCpuMoeFit, true)
  assert.equal(userSetProfile({ ...fitSeed(), nCpuMoeFit: true }, fitAuto())?.nCpuMoeFit, true)
  assert.equal(userSetProfile({ ...fitSeed(), nglFit: false, nCpuMoeFit: true }, fitAuto())?.nglFit, false)
})

test('offload view (b): a marked profile without offload is returned as stored', () => {
  assert.deepEqual(userSetProfile({ ctx: 4096, userSetOnly: true }, fitSeed()), { ctx: 4096 })
})

test('offload view (b′) and (c): a marked profile with offload numbers gets no inferred fit keys', () => {
  assert.deepEqual(userSetProfile({ nCpuMoe: 3, userSetOnly: true }, fitSeed()), { nCpuMoe: 3 })
  assert.deepEqual(userSetProfile({ ngl: 99, nCpuMoe: 2, userSetOnly: true }, fitSeed()), { ngl: 99, nCpuMoe: 2 })
})

test('offload resolved (a): an old whole draft loads pinned', () => {
  const m = moe()
  const r = resolveProfile(m, SYS, { ...legacySeedProfile(m, SYS, DEFAULTS) }, undefined, DEFAULTS)
  assert.deepEqual(fitKeysOf(r), { nglFit: false, nCpuMoeFit: false })
})

test('offload resolved (b′): a marked nCpuMoe loads pinned at that number', () => {
  const r = resolveProfile(moe(), SYS, { nCpuMoe: 3, userSetOnly: true }, undefined, DEFAULTS)
  assert.deepEqual(fitKeysOf(r), { nglFit: false, nCpuMoeFit: false })
  assert.equal(r.nCpuMoe, 3)
})

test('offload resolved (c): an auto-tuned pinned save loads pinned', () => {
  const r = resolveProfile(moe(), SYS, { ngl: 99, nCpuMoe: 2, userSetOnly: true }, undefined, DEFAULTS)
  assert.deepEqual(fitKeysOf(r), { nglFit: false, nCpuMoeFit: false })
})

test('offload resolved: a request override that sets ngl loads pinned', () => {
  const r = resolveProfile(moe(), SYS, undefined, { ngl: 20 }, DEFAULTS)
  assert.equal(r.ngl, 20)
  assert.deepEqual(fitKeysOf(r), { nglFit: false, nCpuMoeFit: false })
})

test('offload resolved: an explicit Auto-fit request beats a saved profile\'s inferred pin', () => {
  const r = resolveProfile(moe(), SYS, { ngl: 99, nCpuMoe: 2, userSetOnly: true }, { nCpuMoeFit: true }, DEFAULTS)
  assert.equal(r.nCpuMoeFit, true)
})

test('offload resolved: a stored profile is never rewritten by the read', () => {
  const saved: Partial<LoadProfile> = { ngl: 99, nCpuMoe: 2, userSetOnly: true }
  resolveProfile(moe(), SYS, saved, undefined, DEFAULTS)
  assert.deepEqual(saved, { ngl: 99, nCpuMoe: 2, userSetOnly: true })
})

test('legacySeedProfile never carries fit keys, for a GGUF or a .litertlm', () => {
  const gguf = legacySeedProfile(moe(), SYS, DEFAULTS, fitAuto())
  assert.equal('nglFit' in gguf || 'nCpuMoeFit' in gguf, false)
  const bundle = qwen3()
  const litert = legacySeedProfile(bundle, SYS, DEFAULTS, { ...automaticProfile(bundle, SYS, DEFAULTS), nglFit: true, nCpuMoeFit: true })
  assert.equal('nglFit' in litert || 'nCpuMoeFit' in litert, false)
})

// End to end with the real automatic profile (plan task 7): on a fit-by-default host an untouched or marked profile
// loads with llama.cpp's fit; an old whole draft and an auto-tuned pinned save keep their numbers.
const WIN_NVIDIA: SysInfo = { ...SYS, os: 'win32/x64' }
const FIT_CAPS = { kvTypes: [], flags: ['--fit', '--fit-target', '--parallel', '--n-cpu-moe'] }
const argvOf = (p: LoadProfile) => profileToArgs(p, moe(), FIT_CAPS, 16, WIN_NVIDIA, undefined, { headroomMb: 1024 })
const offloadOf = (args: string[]) => ({
  ngl: args.includes('-ngl') ? args[args.indexOf('-ngl') + 1] : null,
  nCpuMoe: args.includes('--n-cpu-moe') ? args[args.indexOf('--n-cpu-moe') + 1] : null,
  fitTarget: args.includes('--fit-target') ? args[args.indexOf('--fit-target') + 1] : null,
})
const FIT = { ngl: null, nCpuMoe: null, fitTarget: '1024' }

test('task 7 (b): a marked profile without offload loads with the fit', () => {
  assert.deepEqual(offloadOf(argvOf(resolveProfile(moe(), WIN_NVIDIA, { ctx: 4096, userSetOnly: true }, undefined, DEFAULTS))), FIT)
})

test('task 7 (d): a model with no saved profile loads with the fit', () => {
  assert.deepEqual(offloadOf(argvOf(resolveProfile(moe(), WIN_NVIDIA, undefined, undefined, DEFAULTS))), FIT)
})

test('task 7 (a): an old whole draft loads pinned, with the numbers it always had', () => {
  const seed = legacySeedProfile(moe(), WIN_NVIDIA, DEFAULTS)
  const r = resolveProfile(moe(), WIN_NVIDIA, { ...seed }, undefined, DEFAULTS)
  assert.deepEqual(offloadOf(argvOf(r)), { ngl: '99', nCpuMoe: String(seed.nCpuMoe), fitTarget: null })
})

test('task 7 (c): an auto-tuned pinned save loads its tuned numbers', () => {
  const r = resolveProfile(moe(), WIN_NVIDIA, { ngl: 99, nCpuMoe: 7, userSetOnly: true, tunedBy: 'bench' }, undefined, DEFAULTS)
  assert.deepEqual(offloadOf(argvOf(r)), { ngl: '99', nCpuMoe: '7', fitTarget: null })
})

test('task 7 (a″): an old whole draft with Auto-fit on loads with the fit', () => {
  const seed = legacySeedProfile(moe(), WIN_NVIDIA, DEFAULTS)
  const r = resolveProfile(moe(), WIN_NVIDIA, { ...seed, nCpuMoeFit: true }, undefined, DEFAULTS)
  assert.deepEqual(offloadOf(argvOf(r)), FIT)
})

// The dialog re-saves an old whole draft as the view plus the marker, even when the user touched nothing. That save must
// load exactly what the draft loaded: with the stored numbers dropped from the view it lost the pin and moved to the fit.
const resavedFromTheDialog = (stored: Partial<LoadProfile>, m: ModelEntry): Partial<LoadProfile> =>
  ({ ...userSetProfile(stored, legacySeedProfile(m, WIN_NVIDIA, DEFAULTS)), userSetOnly: true })
const loadArgv = (m: ModelEntry, stored: Partial<LoadProfile>) =>
  profileToArgs(resolveProfile(m, WIN_NVIDIA, stored, undefined, DEFAULTS), m, FIT_CAPS, 16, WIN_NVIDIA, undefined, { headroomMb: 1024 })
const oldWholeDraft = (m: ModelEntry, over: Partial<LoadProfile> = {}): Partial<LoadProfile> =>
  ({ ...legacySeedProfile(m, WIN_NVIDIA, DEFAULTS), ctx: 16384, ...over })

for (const [name, m, movedBy] of [
  ['dense', model(), 0],
  ['MoE with nCpuMoe equal to the seed', moe(), 0],
  ['MoE with nCpuMoe moved off the seed', moe(), 3],
] as const) {
  test(`re-saving an untouched old whole draft loads the same argv: ${name}`, () => {
    const stored = oldWholeDraft(m)
    stored.nCpuMoe = stored.nCpuMoe! + movedBy
    const resaved = resavedFromTheDialog(stored, m)
    assert.deepEqual(loadArgv(m, resaved), loadArgv(m, stored))
    assert.equal('nglFit' in resaved || 'nCpuMoeFit' in resaved, false, 'no inferred fit key is stored')
  })
}

for (const stored of [true, false]) {
  test(`re-saving an old whole draft keeps a stored nCpuMoeFit: ${stored} and its argv`, () => {
    const draft = oldWholeDraft(moe(), { nCpuMoeFit: stored })
    const resaved = resavedFromTheDialog(draft, moe())
    assert.equal(resaved.nCpuMoeFit, stored)
    assert.deepEqual(loadArgv(moe(), resaved), loadArgv(moe(), draft))
  })
}
