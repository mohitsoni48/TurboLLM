import { test } from 'node:test'
import assert from 'node:assert/strict'
import { automaticProfile, defaultGpu, deriveDefault, profileToArgs, resolveProfile, type LoadProfile } from './profile'
import type { ModelEntry } from './scanner'
import type { SysInfo } from '../sysinfo/sysinfo'
import { defaultConfig, type Capabilities } from '../config/config'

const sys: SysInfo = {
  os: 'win32/x64',
  cpu: 'Test CPU',
  cores: 16,
  ramMB: 65536,
  gpus: [{ name: 'Test GPU', vramMb: 16000, vendor: 'nvidia' }],
}

const cpuOnly: SysInfo = { ...sys, gpus: [] }

const denseModel: ModelEntry = {
  key: 'dense-test', name: 'Dense Test', path: 'x.gguf', dir: '.', format: 'gguf',
  sizeBytes: 1e9, sizeLabel: '1B', arch: 'llama', quant: 'Q4_K_M', nativeCtx: 8192,
  blockCount: 32, headCountKv: 8, headDim: 0, moe: false, expertCount: 0, nextnLayers: 0,
  vision: false, audio: false, mmprojPath: null, mmprojSizeBytes: 0, perLayerEmbdBytes: 0, hasChatTemplate: true, reasoningEffort: false, embedding: false,
  incomplete: false, parseError: null, loaded: false, hasProfile: false,
  benchTps: null, mtime: '',
}

const moeModel: ModelEntry = { ...denseModel, key: 'moe-test', name: 'MoE Test', moe: true, expertCount: 8 }

// Empty flags/kvTypes = unprobed → `has()` and `kvOk()` in profileToArgs graceful-degrade to
// "allow" (see profile.ts comments), so every flag under test is actually emitted when expected.
const caps: Capabilities = { kvTypes: [], flags: [] }

// A probed engine with llama.cpp's fit: only such an engine gets fit mode (planOffload; ADR-190 Finding C closed).
const fitCaps: Capabilities = { kvTypes: [], flags: ['--fit', '--fit-target', '--parallel', '--n-cpu-moe'] }

test('profileToArgs: emits -ngl by default', () => {
  const p = { ...deriveDefault(denseModel, sys), ngl: 20 }
  const args = profileToArgs(p, denseModel, caps)
  assert.deepEqual(args.slice(args.indexOf('-ngl'), args.indexOf('-ngl') + 2), ['-ngl', '20'])
})

test('profileToArgs: nglFit omits -ngl entirely, regardless of the stale ngl value', () => {
  const p = { ...deriveDefault(denseModel, sys), ngl: 20, nglFit: true }
  const args = profileToArgs(p, denseModel, fitCaps)
  assert.equal(args.includes('-ngl'), false)
})

test('profileToArgs: nglFit false/absent keeps emitting -ngl (backward compat)', () => {
  const p = { ...deriveDefault(denseModel, sys), ngl: 99 }
  const args = profileToArgs(p, denseModel, caps)
  assert.equal(args.includes('-ngl'), true)
})

test('profileToArgs: emits --n-cpu-moe by default on an MoE model', () => {
  const p = { ...deriveDefault(moeModel, sys), nCpuMoe: 4 }
  const args = profileToArgs(p, moeModel, caps)
  assert.deepEqual(args.slice(args.indexOf('--n-cpu-moe'), args.indexOf('--n-cpu-moe') + 2), ['--n-cpu-moe', '4'])
})

test('profileToArgs: still emits --n-cpu-moe 0 explicitly when -ngl is also explicit, not just omits it (BeeLlama fit-abort regression)', () => {
  // Omitting --n-cpu-moe at nCpuMoe=0 used to be treated as equivalent to passing 0, since
  // mainline llama.cpp defaults to zero MoE CPU-offload anyway. But whenever -ngl is ALSO
  // explicit (p.ngl > 0, same gate as the -ngl push itself), BeeLlama.cpp's fork runs its own
  // implicit fit-placement pass whenever --n-cpu-moe is absent — which then aborts because -ngl
  // is already pinned ("n_gpu_layers already set by user to N, abort", live-reproduced
  // 2026-08-06) and falls through to loading every expert on GPU with no real offload, silently
  // spilling to system RAM. Auto-tune's own nCpuMoe=0 search candidate hit this exact path.
  // Passing --n-cpu-moe 0 explicitly (like every other tested value) avoids the ambiguity
  // outright.
  const p = { ...deriveDefault(moeModel, sys), ngl: 99, nCpuMoe: 0 }
  const args = profileToArgs(p, moeModel, caps)
  assert.deepEqual(args.slice(args.indexOf('--n-cpu-moe'), args.indexOf('--n-cpu-moe') + 2), ['--n-cpu-moe', '0'])
})

test('profileToArgs: nCpuMoe=0 stays omitted when ngl=0 on a box with no detected GPU — no -ngl to collide with', () => {
  // With no detected GPU, ngl=0 is deriveDefault's placeholder and -ngl itself stays absent (the
  // engine's own default), so there's no explicit -ngl on the command line for an absent
  // --n-cpu-moe to collide with — forcing --n-cpu-moe 0 here would needlessly suppress a fit pass
  // that runs cleanly on its own.
  const p = { ...deriveDefault(moeModel, cpuOnly), ngl: 0, nCpuMoe: 0 }
  const args = profileToArgs(p, moeModel, caps, 16, cpuOnly)
  assert.equal(args.includes('-ngl'), false)
  assert.equal(args.includes('--n-cpu-moe'), false)
})

test('profileToArgs: ngl=0 on a GPU box emits an explicit -ngl 0 — an absent -ngl means "auto" (GPU) to llama.cpp', () => {
  // Current llama.cpp defaults n_gpu_layers to -1 ("auto") with -fit on, so omitting -ngl
  // auto-fits the model onto the GPU: a user who set GPU layers to 0 (to keep the model's weights
  // and KV cache off the GPU) got a GPU load while the UI said "0 layers".
  const dense = profileToArgs({ ...deriveDefault(denseModel, sys), ngl: 0 }, denseModel, caps, 16, sys)
  assert.deepEqual(dense.slice(dense.indexOf('-ngl'), dense.indexOf('-ngl') + 2), ['-ngl', '0'])
  // MoE: -ngl is explicit now, so --n-cpu-moe follows it (the BeeLlama fit-abort rule above).
  const moe = profileToArgs({ ...deriveDefault(moeModel, sys), ngl: 0, nCpuMoe: 4 }, moeModel, caps, 16, sys)
  assert.deepEqual(moe.slice(moe.indexOf('-ngl'), moe.indexOf('-ngl') + 2), ['-ngl', '0'])
  assert.deepEqual(moe.slice(moe.indexOf('--n-cpu-moe'), moe.indexOf('--n-cpu-moe') + 2), ['--n-cpu-moe', '4'])
  // Auto-fit still omits it; and without a SysInfo (no detected GPU known) nothing changes.
  assert.equal(profileToArgs({ ...deriveDefault(denseModel, sys), ngl: 0, nglFit: true }, denseModel, fitCaps, 16, sys).includes('-ngl'), false)
  assert.equal(profileToArgs({ ...deriveDefault(denseModel, sys), ngl: 0 }, denseModel, caps).includes('-ngl'), false)
})

test('profileToArgs: the no-GPU-detected default (ngl 0) still leaves -ngl to the engine, as before', () => {
  // deriveDefault/applyGlobalDefaults put 0 here only because no GPU was detected — not a user
  // choice — so a GPU the detection missed keeps the engine's own offload behaviour.
  const p = deriveDefault(denseModel, cpuOnly)
  assert.equal(p.ngl, 0)
  assert.equal(profileToArgs(p, denseModel, caps, 16, cpuOnly).includes('-ngl'), false)
})

test('profileToArgs: --n-cpu-moe stays gated by engine capability even at nCpuMoe=0', () => {
  // The capability gate (has('--n-cpu-moe')) must still win over the new always-explicit-at-0
  // behavior — an engine whose probed --help genuinely lacks --n-cpu-moe must never receive it,
  // at any value, same as every other flag in this function.
  const limited: Capabilities = { kvTypes: [], flags: ['-ngl', '--parallel'] }
  const p = { ...deriveDefault(moeModel, sys), ngl: 99, nCpuMoe: 0 }
  const args = profileToArgs(p, moeModel, limited)
  assert.equal(args.includes('--n-cpu-moe'), false)
})

test('profileToArgs: nCpuMoeFit omits --n-cpu-moe entirely, regardless of the stale value', () => {
  const p = { ...deriveDefault(moeModel, sys), nCpuMoe: 4, nCpuMoeFit: true }
  const args = profileToArgs(p, moeModel, fitCaps)
  assert.equal(args.includes('--n-cpu-moe'), false)
})

test('profileToArgs: nCpuMoeFit on a MoE model ALSO omits -ngl (2026-08-03 OOM fix)', () => {
  // llama.cpp's own -fit (fit.cpp `common_params_fit_params`) throws the instant -ngl is
  // explicit, before it ever reaches the MoE tensor-placement step — leaving -ngl in place
  // while only omitting --n-cpu-moe doesn't get a partial fit, it gets NO fit at all, and the
  // engine falls through to loading -ngl layers (every expert included) with zero MoE offload.
  const p = { ...deriveDefault(moeModel, sys), ngl: 43, nCpuMoe: 4, nCpuMoeFit: true }
  const args = profileToArgs(p, moeModel, fitCaps)
  assert.equal(args.includes('-ngl'), false)
  assert.equal(args.includes('--n-cpu-moe'), false)
})

test('profileToArgs: nCpuMoeFit false/absent on a MoE model keeps emitting -ngl (backward compat)', () => {
  const p = { ...deriveDefault(moeModel, sys), ngl: 43, nCpuMoe: 4 }
  const args = profileToArgs(p, moeModel, caps)
  assert.deepEqual(args.slice(args.indexOf('-ngl'), args.indexOf('-ngl') + 2), ['-ngl', '43'])
})

test('profileToArgs: --n-cpu-moe never emitted for a non-MoE model even without nCpuMoeFit', () => {
  const p = { ...deriveDefault(denseModel, sys), nCpuMoe: 4 }
  const args = profileToArgs(p, denseModel, caps)
  assert.equal(args.includes('--n-cpu-moe'), false)
})

test('profileToArgs: nglFit is ignored for MoE models — -ngl still emitted (pre-release review, Finding D)', () => {
  // The UI hides "Auto-fit GPU layers" and force-shows the slider for MoE models (nCpuMoeFit
  // is the real MoE offload control there); a stray nglFit:true on a MoE profile must not
  // silently turn that still-visible slider into a no-op.
  const p = { ...deriveDefault(moeModel, sys), ngl: 20, nglFit: true }
  const args = profileToArgs(p, moeModel, caps)
  assert.deepEqual(args.slice(args.indexOf('-ngl'), args.indexOf('-ngl') + 2), ['-ngl', '20'])
})

// Fit mode through planOffload (offload.ts): the fit only on a probed --fit engine, --fit-target from Settings' headroom.

const moeFit = (over: Partial<LoadProfile> = {}): LoadProfile => ({ ...deriveDefault(moeModel, sys), ngl: 99, nCpuMoe: 4, nCpuMoeFit: true, ...over })
const fitTargetsOf = (args: string[]) => args.filter((a) => a === '--fit-target').length

test('profileToArgs: fit mode sends --fit-target <headroom> where -ngl was, and no -ngl or --n-cpu-moe', () => {
  const p = moeFit()
  const args = profileToArgs(p, moeModel, fitCaps, 16, sys, undefined, { headroomMb: 1024 })
  assert.deepEqual(args.slice(0, 4), ['-c', String(p.ctx), '--fit-target', '1024'])
  assert.equal(args.includes('-ngl'), false)
  assert.equal(args.includes('--n-cpu-moe'), false)
})

test('profileToArgs: no --fit-target for the spill sentinel 0 or without a headroom', () => {
  assert.equal(profileToArgs(moeFit(), moeModel, fitCaps, 16, sys, undefined, { headroomMb: 0 }).includes('--fit-target'), false)
  assert.equal(profileToArgs(moeFit(), moeModel, fitCaps, 16, sys).includes('--fit-target'), false)
})

test('profileToArgs: the user\'s own --fit-target in extra args wins over the headroom', () => {
  const args = profileToArgs(moeFit({ extraArgs: ['--fit-target', '512'] }), moeModel, fitCaps, 16, sys, undefined, { headroomMb: 1024 })
  assert.equal(fitTargetsOf(args), 1)
  assert.deepEqual(args.slice(-2), ['--fit-target', '512'])
  assert.equal(fitTargetsOf(profileToArgs(moeFit({ extraArgs: ['-fitt', '512'] }), moeModel, fitCaps, 16, sys, undefined, { headroomMb: 1024 })), 0)
})

test('profileToArgs: Auto-fit on ik_llama.cpp keeps the pinned offload, since its --fit is off unless asked for', () => {
  const ikCaps = { kvTypes: [], flags: ['--fit', '--fit-margin', '--n-cpu-moe'] }
  const args = profileToArgs(moeFit(), moeModel, ikCaps, 16, sys, undefined, { headroomMb: 1024 })
  assert.equal(args.includes('-ngl'), true)
  assert.equal(args.includes('--n-cpu-moe'), true)
})

test('profileToArgs: Finding C closed — Auto-fit on an unprobed engine loads pinned, never CPU-only', () => {
  const moe = profileToArgs(moeFit(), moeModel, caps, 16, sys)
  assert.deepEqual(moe.slice(moe.indexOf('-ngl'), moe.indexOf('-ngl') + 2), ['-ngl', '99'])
  assert.deepEqual(moe.slice(moe.indexOf('--n-cpu-moe'), moe.indexOf('--n-cpu-moe') + 2), ['--n-cpu-moe', '4'])
  const dense = profileToArgs({ ...deriveDefault(denseModel, sys), ngl: 99, nglFit: true }, denseModel, caps, 16, sys)
  assert.equal(dense.includes('-ngl'), true)
})

test('profileToArgs: a user tensor split, row split or -ot in extra args keeps an Auto-fit load pinned', () => {
  const blocked: LoadProfile[] = [
    moeFit({ extraArgs: ['-ot', 'exps=CPU'] }),
    moeFit({ gpu: { ...defaultGpu(), tensorSplit: [3, 1] } }),
    moeFit({ gpu: { ...defaultGpu(), splitMode: 'row' } }),
  ]
  for (const p of blocked) {
    assert.equal(profileToArgs(p, moeModel, fitCaps, 16, sys, undefined, { headroomMb: 1024 }).includes('-ngl'), true, JSON.stringify(p.gpu) + p.extraArgs.join(' '))
  }
})

test('profileToArgs: an explicit Auto-fit works on hosts outside the fit-by-default set (Android, macOS, AMD APU)', () => {
  const hosts: SysInfo[] = [
    { ...sys, os: 'android/arm64', gpus: [{ name: 'Mali', vramMb: 8000, vendor: 'arm', unified: true }] },
    { ...sys, os: 'darwin/arm64', gpus: [{ name: 'Apple M3', vramMb: 24000, vendor: 'apple', unified: true }] },
    { ...sys, os: 'linux/x64', gpus: [{ name: 'Radeon 890M', vramMb: 32000, vendor: 'amd', unified: true }] },
  ]
  for (const host of hosts) {
    const args = profileToArgs(moeFit(), moeModel, fitCaps, 16, host, undefined, { headroomMb: 1024 })
    assert.equal(args.includes('-ngl'), false, host.os)
    assert.equal(args.includes('--fit-target'), true, host.os)
  }
})

// The automatic profile asks for llama.cpp's fit on fit-by-default hosts (plan task 7, Windows/Linux with a separate
// NVIDIA or AMD GPU); every other host keeps today's pinned default exactly. The pinned numbers stay as the fallback for
// engines without --fit.

const PROBED_CAPS: Capabilities = {
  kvTypes: [],
  flags: ['--fit', '--fit-target', '--parallel', '--n-cpu-moe', '--flash-attn', '--split-mode', '--tensor-split', '--main-gpu'],
}
const PROBED_WITHOUT_FIT: Capabilities = { ...PROBED_CAPS, flags: PROBED_CAPS.flags.filter((f) => f !== '--fit' && f !== '--fit-target') }
const untuned = (m: ModelEntry, host: SysInfo = sys, ngl = 99) => automaticProfile(m, host, { ...defaultConfig().modelDefaults, ngl })
const argvAt = (p: LoadProfile, m: ModelEntry, c: Capabilities, host: SysInfo = sys, headroomMb = 1024) =>
  profileToArgs(p, m, c, 16, host, undefined, { headroomMb })
const pairAt = (args: string[], flag: string) => (args.includes(flag) ? args.slice(args.indexOf(flag), args.indexOf(flag) + 2) : [])
const withoutFitKeys = ({ nglFit: _a, nCpuMoeFit: _b, ...rest }: LoadProfile) => rest

test('untuned default: a MoE model on a Windows NVIDIA box loads with llama.cpp\'s fit and the headroom as target', () => {
  const args = argvAt(untuned(moeModel), moeModel, PROBED_CAPS)
  assert.equal(args.includes('-ngl'), false)
  assert.equal(args.includes('--n-cpu-moe'), false)
  assert.deepEqual(pairAt(args, '--fit-target'), ['--fit-target', '1024'])
})

test('untuned default: a dense model on a Windows NVIDIA box loads with llama.cpp\'s fit', () => {
  const args = argvAt(untuned(denseModel), denseModel, PROBED_CAPS)
  assert.equal(args.includes('-ngl'), false)
  assert.deepEqual(pairAt(args, '--fit-target'), ['--fit-target', '1024'])
})

test('untuned default: an unprobed engine or one without --fit gets today\'s pinned numbers', () => {
  for (const c of [caps, PROBED_WITHOUT_FIT]) {
    const moeAuto = untuned(moeModel)
    const moe = argvAt(moeAuto, moeModel, c)
    assert.deepEqual(pairAt(moe, '-ngl'), ['-ngl', '99'])
    assert.deepEqual(pairAt(moe, '--n-cpu-moe'), ['--n-cpu-moe', String(moeAuto.nCpuMoe)])
    assert.deepEqual(pairAt(argvAt(untuned(denseModel), denseModel, c), '-ngl'), ['-ngl', '99'])
  }
})

test('untuned default: the spill sentinel (headroom 0) leaves llama.cpp its own margin', () => {
  const args = argvAt(untuned(moeModel), moeModel, PROBED_CAPS, sys, 0)
  for (const flag of ['-ngl', '--n-cpu-moe', '--fit-target']) assert.equal(args.includes(flag), false, flag)
})

test('untuned default: Settings > GPU layers changed from 99 is used as is, fit off', () => {
  const moeAuto = untuned(moeModel, sys, 0)
  const moe = argvAt(moeAuto, moeModel, PROBED_CAPS)
  assert.deepEqual(pairAt(moe, '-ngl'), ['-ngl', '0'])
  assert.deepEqual(pairAt(moe, '--n-cpu-moe'), ['--n-cpu-moe', String(moeAuto.nCpuMoe)])
  assert.deepEqual(pairAt(argvAt(untuned(denseModel, sys, 0), denseModel, PROBED_CAPS), '-ngl'), ['-ngl', '0'])
})

test('untuned default: no GPU means no fit keys and no -ngl', () => {
  const p = deriveDefault(moeModel, cpuOnly)
  assert.equal('nglFit' in p || 'nCpuMoeFit' in p, false)
  assert.equal(argvAt(untuned(moeModel, cpuOnly), moeModel, PROBED_CAPS, cpuOnly).includes('-ngl'), false)
})

const EXCLUDED_HOSTS: SysInfo[] = [
  { ...sys, os: 'android/arm64', gpus: [{ name: 'Mali-G715', vramMb: 8000, vendor: 'arm', unified: true }] },
  { ...sys, os: 'darwin/arm64', gpus: [{ name: 'Apple M3', vramMb: 24000, vendor: 'apple', unified: true }] },
  { ...sys, os: 'linux/x64', gpus: [{ name: 'Radeon 890M', vramMb: 32000, vendor: 'amd', unified: true }] },
  { ...sys, os: 'linux/x64', gpus: [{ name: 'Arc A770', vramMb: 16000, vendor: 'intel' }] },
]

for (const host of EXCLUDED_HOSTS) {
  test(`untuned default on ${host.os} ${host.gpus[0].vendor}${host.gpus[0].unified ? ' unified' : ''}: pinned, exactly as today`, () => {
    for (const m of [moeModel, denseModel]) {
      const auto = untuned(m, host)
      assert.equal('nglFit' in auto || 'nCpuMoeFit' in auto, false)
      assert.deepStrictEqual(auto, withoutFitKeys(auto))
      const args = argvAt(auto, m, PROBED_CAPS, host)
      assert.deepEqual(pairAt(args, '-ngl'), ['-ngl', '99'])
      if (m.moe) assert.deepEqual(pairAt(args, '--n-cpu-moe'), ['--n-cpu-moe', String(auto.nCpuMoe)])
      assert.equal(args.includes('--fit-target'), false)
    }
  })

  test(`an explicit Auto-fit on ${host.os} ${host.gpus[0].vendor} still loads with the fit`, () => {
    const p = resolveProfile(moeModel, host, undefined, { nCpuMoeFit: true }, defaultConfig().modelDefaults)
    const args = argvAt(p, moeModel, PROBED_CAPS, host)
    assert.equal(args.includes('-ngl'), false)
    assert.equal(args.includes('--fit-target'), true)
  })
}

const INCLUDED_HOSTS: SysInfo[] = [
  { ...sys, os: 'linux/x64', gpus: [{ name: 'Radeon RX 7900', vramMb: 24000, vendor: 'amd' }] },
  { ...sys, os: 'win32/x64', gpus: [{ name: 'RTX', vramMb: 16000, vendor: 'nvidia' }, { name: 'Intel UHD', vramMb: 2048, vendor: 'intel', unified: true }] },
]

for (const host of INCLUDED_HOSTS) {
  test(`untuned default on ${host.os} ${host.gpus.map((g) => g.vendor).join('+')}: llama.cpp's fit`, () => {
    const auto = untuned(moeModel, host)
    assert.equal(auto.nglFit, true)
    assert.equal(auto.nCpuMoeFit, true)
    assert.equal(argvAt(auto, moeModel, PROBED_CAPS, host).includes('-ngl'), false)
  })
}
