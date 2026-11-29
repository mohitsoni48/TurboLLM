import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseBuildTag,
  compareBuildTags,
  parsePipVersion,
  comparePipVersions,
  compareVersions,
  decideAutoUpdate,
  normalizeUpdatePolicy,
  resolveUpdateSource,
  tagFromManagedBinPath,
  tagFromVersionString,
  turboquantInstalledTag,
  compareTurboquantTags,
  versionFromPipString,
  parseGitRepo,
  commitFromVersionString,
  computeUpdateStatus,
  UpdateChecker,
  type ResolvedSource,
} from './update'
import { GithubRateLimitError } from './download'
import { latestTagForInstalled } from './update'
import { parseGitRepo as parseGitRepoFromLeaf } from './github-repo'
import type { ReleaseProvenance } from './release-install'
import type { Engine } from '../config/config'
import { UpdateScheduler, engineIsIdle } from './update-scheduler'
import type { Manager } from './manager'
import { ProbeError } from './probe'
import type { Registry } from './registry'
import type { ConfigStore } from '../config/config'

// ─── build-tag comparison ────────────────────────────────────────────────────

test('parseBuildTag: parses b<number>, tolerates case/whitespace/leading v', () => {
  assert.equal(parseBuildTag('b9608'), 9608)
  assert.equal(parseBuildTag('B9761'), 9761)
  assert.equal(parseBuildTag('  b42 '), 42)
  assert.equal(parseBuildTag('vb1234'), 1234)
})

test('parseBuildTag: returns null for non-build-tag shapes', () => {
  assert.equal(parseBuildTag('1.2.3'), null)
  assert.equal(parseBuildTag('latest'), null)
  assert.equal(parseBuildTag('b'), null)
  assert.equal(parseBuildTag('bxyz'), null)
  assert.equal(parseBuildTag(''), null)
})

test('compareBuildTags: equal / newer / older', () => {
  assert.equal(compareBuildTags('b9608', 'b9608'), 'equal')
  assert.equal(compareBuildTags('b9608', 'b9761'), 'newer') // latest is ahead
  assert.equal(compareBuildTags('b9761', 'b9608'), 'older') // latest is behind
})

test('compareBuildTags: malformed on either side → unknown', () => {
  assert.equal(compareBuildTags('b9608', 'latest'), 'unknown')
  assert.equal(compareBuildTags('1.2.3', 'b9761'), 'unknown')
  assert.equal(compareBuildTags('', ''), 'unknown')
})

test('compareBuildTags: falls back to semver for non-build GitHub tags (KoboldCpp/llamafile)', () => {
  // KoboldCpp tags vX.Y.Z; llamafile tags X.Y.Z — neither is a b<number> build tag,
  // so the comparison falls back to semver ordering instead of returning unknown.
  assert.equal(compareBuildTags('v1.115.1', 'v1.115.2'), 'newer') // latest ahead
  assert.equal(compareBuildTags('v1.115.2', 'v1.115.1'), 'older')
  assert.equal(compareBuildTags('1.115.2', '1.115.2'), 'equal')
  assert.equal(compareBuildTags('0.10.2', '0.10.3'), 'newer')
  assert.equal(compareBuildTags('0.10.3', '0.10.3'), 'equal')
})

// ─── pip version comparison ──────────────────────────────────────────────────

test('parsePipVersion: leading dotted-integer release, ignores suffixes', () => {
  assert.deepEqual(parsePipVersion('0.11.2'), [0, 11, 2])
  assert.deepEqual(parsePipVersion('1.2.3rc1+cu124'), [1, 2, 3])
  assert.deepEqual(parsePipVersion('v2.0'), [2, 0])
  assert.equal(parsePipVersion('not-a-version'), null)
})

test('comparePipVersions: equal (incl. trailing-zero), newer, older', () => {
  assert.equal(comparePipVersions('0.11.0', '0.11'), 'equal')
  assert.equal(comparePipVersions('0.11.2', '0.12.0'), 'newer')
  assert.equal(comparePipVersions('0.31.2', '0.31.1'), 'older')
  assert.equal(comparePipVersions('1.0', '2.0'), 'newer')
})

test('comparePipVersions: unparseable side → unknown', () => {
  assert.equal(comparePipVersions('0.11.2', 'unknown'), 'unknown')
  assert.equal(comparePipVersions('weird', '0.1'), 'unknown')
})

test('compareVersions: routes by source', () => {
  assert.equal(compareVersions('github-release', 'b1', 'b2'), 'newer')
  assert.equal(compareVersions('pip', '0.1.0', '0.2.0'), 'newer')
  assert.equal(compareVersions('pip', '0.2.0', '0.1.0'), 'older')
})

// ─── decideAutoUpdate truth table ────────────────────────────────────────────

test('decideAutoUpdate: only auto && hasUpdate && idle applies', () => {
  // auto
  assert.equal(decideAutoUpdate({ policy: 'auto', hasUpdate: true, idle: true }), true)
  assert.equal(decideAutoUpdate({ policy: 'auto', hasUpdate: true, idle: false }), false) // busy waits
  assert.equal(decideAutoUpdate({ policy: 'auto', hasUpdate: false, idle: true }), false) // nothing to do
  // notify never applies
  assert.equal(decideAutoUpdate({ policy: 'notify', hasUpdate: true, idle: true }), false)
  assert.equal(decideAutoUpdate({ policy: 'notify', hasUpdate: true, idle: false }), false)
  // off never applies
  assert.equal(decideAutoUpdate({ policy: 'off', hasUpdate: true, idle: true }), false)
  assert.equal(decideAutoUpdate({ policy: 'off', hasUpdate: true, idle: false }), false)
})

test('normalizeUpdatePolicy: defaults to notify, preserves off/auto', () => {
  assert.equal(normalizeUpdatePolicy(undefined), 'notify')
  assert.equal(normalizeUpdatePolicy('garbage'), 'notify')
  assert.equal(normalizeUpdatePolicy('notify'), 'notify')
  assert.equal(normalizeUpdatePolicy('off'), 'off')
  assert.equal(normalizeUpdatePolicy('auto'), 'auto')
})

// ─── installed-version extraction ────────────────────────────────────────────

test('tagFromManagedBinPath: extracts the build tag from a tag-keyed dir', () => {
  assert.equal(
    tagFromManagedBinPath('/home/u/.turbollm/engines/llama.cpp-b9608-cuda/llama-server'),
    'b9608',
  )
  assert.equal(
    tagFromManagedBinPath('C:\\Users\\u\\.turbollm\\engines\\llama.cpp-b9761-vulkan\\llama-server.exe'),
    'b9761',
  )
  assert.equal(tagFromManagedBinPath('/some/user/path/llama-server'), '')
})

test('tagFromVersionString: pulls a b<number> tag out of a probe string', () => {
  assert.equal(tagFromVersionString('version: 1.2.3 (b9608)'), 'b9608')
  assert.equal(tagFromVersionString('llama-server build b9761 commit abc'), 'b9761')
  assert.equal(tagFromVersionString('no build tag here'), '')
})

test('versionFromPipString: strips the package label', () => {
  assert.equal(versionFromPipString('mlx-lm 0.31.2'), '0.31.2')
  assert.equal(versionFromPipString('vllm 0.11.2'), '0.11.2')
  assert.equal(versionFromPipString('0.9.0'), '0.9.0')
})

// ─── resolveUpdateSource ─────────────────────────────────────────────────────

function eng(partial: Partial<Engine>): Engine {
  return {
    id: 'e1',
    name: 'x',
    binPath: '/p/llama-server',
    kind: 'llama-server',
    version: '',
    capabilities: { kvTypes: [], flags: [] },
    addedAt: '2026-01-01T00:00:00Z',
    ...partial,
  }
}

test('resolveUpdateSource: managed official llama.cpp → ggml-org repo + tag from path', () => {
  const src = resolveUpdateSource(
    eng({ binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server', version: 'version: b9608' }),
  )
  assert.deepEqual(src, { source: 'github-release', ref: 'ggml-org/llama.cpp', installed: 'b9608' })
})

// On Android (Termux) the managed build is TurboLLM's own cross-compile, one pinned file on Hugging Face: upstream's
// newer tags have no Android asset there, so an update offered against them could only fail with HTTP 404.
test('resolveUpdateSource: a managed llama.cpp build on Android has no update source', async (t) => {
  const actualPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'android' })
  t.after(() => Object.defineProperty(process, 'platform', { value: actualPlatform }))
  const engine = eng({ binPath: '/data/data/com.termux/files/home/.turbollm/engines/llama.cpp-b9608-cpu/llama-server' })
  assert.equal(resolveUpdateSource(engine), null)
  const st = await computeUpdateStatus(engine, async () => 'b10818')
  assert.equal(st.hasUpdate, false)
  assert.equal(st.error, 'no_source')
})

test('resolveUpdateSource: turboquant fork → fork repo + release tag from the probed version', () => {
  // The probe stores RE_VERSION's capture of `version: b10298-2.0.0 (build 11426, commit cda0f9256)`.
  const src = resolveUpdateSource(
    eng({ binPath: '/root/engines/turboquant/build/bin/llama-server', version: 'b10298-2.0.0 (build 11426, commit cda0f9256)' }),
  )
  assert.equal(src?.source, 'github-release')
  assert.equal(src?.ref, 'AtomicBot-ai/atomic-llama-cpp-turboquant')
  assert.equal(src?.installed, 'b10298-2.0.0')
})

test('turboquantInstalledTag: release tag, else the commit of a pre-tag build, else empty', () => {
  assert.equal(turboquantInstalledTag('b10298-2.0.0 (build 11426, commit cda0f9256)'), 'b10298-2.0.0')
  assert.equal(turboquantInstalledTag('1 (519f0c5)'), '519f0c5') // per-platform release era
  assert.equal(turboquantInstalledTag('unknown'), '')
})

test('compareTurboquantTags: the fork semver decides first, then the upstream build', () => {
  assert.equal(compareTurboquantTags('b10269-1.7.0', 'b10298-2.0.0'), 'newer')
  assert.equal(compareTurboquantTags('b10269-1.5.0', 'b10269-1.7.0'), 'newer') // same build, newer fork release
  assert.equal(compareTurboquantTags('b10298-2.0.0', 'b10298-2.0.0'), 'equal')
  assert.equal(compareTurboquantTags('b10298-2.0.0', 'b10269-1.7.0'), 'older')
  assert.equal(compareTurboquantTags('b10200-2.0.0', 'b10298-2.0.0'), 'newer')
})

test('compareTurboquantTags: a pre-tag commit build is behind any release; garbage is unknown', () => {
  assert.equal(compareTurboquantTags('519f0c5', 'b10298-2.0.0'), 'newer')
  assert.equal(compareTurboquantTags('', 'b10298-2.0.0'), 'unknown')
  assert.equal(compareTurboquantTags('b10298-2.0.0', 'turboquant-linux-x64-vulkan-519f0c5'), 'unknown')
})

test('computeUpdateStatus: a pre-tag TurboQuant install is offered the current release', async () => {
  const e = eng({ binPath: '/root/engines/turboquant/build/bin/llama-server', version: '1 (519f0c5)' })
  const st = await computeUpdateStatus(e, async () => 'b10298-2.0.0')
  assert.equal(st.installed, '519f0c5')
  assert.equal(st.hasUpdate, true)
  assert.equal(st.comparable, true)
})

test('computeUpdateStatus: an up-to-date TurboQuant install has no update', async () => {
  const e = eng({ binPath: '/root/engines/turboquant/build/bin/llama-server', version: 'b10298-2.0.0 (build 11426, commit cda0f9256)' })
  const st = await computeUpdateStatus(e, async () => 'b10298-2.0.0')
  assert.equal(st.hasUpdate, false)
  assert.equal(st.comparable, true)
})

test('the pinned 1Cat wheel never updates from stock vLLM on PyPI', () => {
  assert.equal(resolveUpdateSource(eng({ kind: 'vllm', version: '1cat-vllm 1.5.4+cu128' })), null)
})

test('resolveUpdateSource: mlx/vllm → PyPI package + stripped version', () => {
  assert.deepEqual(resolveUpdateSource(eng({ kind: 'mlx', version: 'mlx-lm 0.31.2' })), {
    source: 'pip',
    ref: 'mlx-lm',
    installed: '0.31.2',
  })
  assert.deepEqual(resolveUpdateSource(eng({ kind: 'vllm', version: 'vllm 0.11.2' })), {
    source: 'pip',
    ref: 'vllm',
    installed: '0.11.2',
  })
  assert.deepEqual(resolveUpdateSource(eng({ kind: 'mlx-vlm', version: 'mlx-vlm 0.6.4' })), {
    source: 'pip',
    ref: 'mlx-vlm',
    installed: '0.6.4',
  })
})

test('resolveUpdateSource: sglang → PyPI package + stripped version (regression, was missing entirely)', () => {
  // SGLang shipped (ADR-120) alongside vLLM but never got an update-source branch, so its
  // Update button/badge never appeared and an `auto` update policy never fired.
  assert.deepEqual(resolveUpdateSource(eng({ kind: 'sglang', version: 'sglang 0.4.1' })), {
    source: 'pip',
    ref: 'sglang',
    installed: '0.4.1',
  })
})

test('resolveUpdateSource: litert-lm → PyPI package + stripped version', () => {
  assert.deepEqual(resolveUpdateSource(eng({ kind: 'litert-lm', version: 'litert-lm 0.17.1' })), {
    source: 'pip',
    ref: 'litert-lm',
    installed: '0.17.1',
  })
})

// The in-app SDK engine ships inside the Android APK and updates with the app: there is no feed to probe (plan R-4).
test('resolveUpdateSource: the in-app turbollm-sdk engine has no update source', () => {
  assert.equal(resolveUpdateSource(eng({ kind: 'turbollm-sdk', binPath: '', version: 'in-app' })), null)
})

test('resolveUpdateSource: koboldcpp/llamafile → GitHub repo + stored tag (Phase 4)', () => {
  assert.deepEqual(resolveUpdateSource(eng({ kind: 'koboldcpp', version: 'v1.115.2' })), {
    source: 'github-release',
    ref: 'LostRuins/koboldcpp',
    installed: 'v1.115.2',
  })
  assert.deepEqual(resolveUpdateSource(eng({ kind: 'llamafile', version: '0.10.3' })), {
    source: 'github-release',
    ref: 'Mozilla-Ocho/llamafile',
    installed: '0.10.3',
  })
})

test('computeUpdateStatus: koboldcpp semver update is detected end-to-end (Phase 4)', async () => {
  const e = eng({ kind: 'koboldcpp', version: 'v1.115.1' })
  const st = await computeUpdateStatus(e, async () => 'v1.115.2')
  assert.equal(st.installed, 'v1.115.1')
  assert.equal(st.latest, 'v1.115.2')
  assert.equal(st.hasUpdate, true)
  assert.equal(st.comparable, true)
})

test('resolveUpdateSource: user-added arbitrary binary → null (no honest source)', () => {
  assert.equal(resolveUpdateSource(eng({ binPath: '/opt/my/llama-server', version: 'b9608' })), null)
})

// ─── computeUpdateStatus: no false latest on error ───────────────────────────

test('computeUpdateStatus: hasUpdate true when latest is newer', async () => {
  const e = eng({ binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  const st = await computeUpdateStatus(e, async () => 'b9761')
  assert.equal(st.installed, 'b9608')
  assert.equal(st.latest, 'b9761')
  assert.equal(st.hasUpdate, true)
  assert.equal(st.comparable, true)
  assert.equal(st.error, undefined)
})

test('computeUpdateStatus: up to date → hasUpdate false', async () => {
  const e = eng({ binPath: '/root/engines/llama.cpp-b9761-cuda/llama-server' })
  const st = await computeUpdateStatus(e, async () => 'b9761')
  assert.equal(st.hasUpdate, false)
  assert.equal(st.latest, 'b9761')
  assert.equal(st.comparable, true)
})

test('computeUpdateStatus: network failure NEVER fabricates a latest', async () => {
  const e = eng({ binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  const st = await computeUpdateStatus(e, async () => {
    throw new Error('getaddrinfo ENOTFOUND')
  })
  assert.equal(st.latest, null)
  assert.equal(st.hasUpdate, false)
  assert.equal(st.error, 'offline')
  assert.ok(st.checkedAt) // timestamp always present
})

test('computeUpdateStatus: a b-tag install compares against the newest BUILD tag, not releases/latest', async () => {
  // Regression: llama.cpp tags every build `b#####` but also cuts semver releases (`v0.4.0`),
  // and GitHub marks the semver one as "latest". Comparing b10455 against v0.4.0 is
  // incomparable, so the engine reported "update status unavailable" forever despite being
  // hundreds of builds behind. The fetcher below mimics the real resolver's choice.
  const e = eng({ binPath: '/root/engines/llama.cpp-b10455-cuda/llama-server' })
  const st = await computeUpdateStatus(e, async (src) => {
    assert.equal(src.installed, 'b10455')
    return 'b10818'
  })
  assert.equal(st.latest, 'b10818')
  assert.equal(st.hasUpdate, true)
  assert.equal(st.comparable, true)
})

test('computeUpdateStatus: a semver-tagged engine is unaffected by the build-tag path', async () => {
  const e = eng({ kind: 'koboldcpp', version: '1.99.2' })
  const st = await computeUpdateStatus(e, async () => '1.99.3')
  assert.equal(st.latest, '1.99.3')
  assert.equal(st.hasUpdate, true)
})

test('computeUpdateStatus: an exhausted GitHub quota reports rate_limited, NOT offline', async () => {
  // Regression: a spent rate limit used to surface as 'offline', which told the user their
  // machine had no network when it was online and the real fix was to add a GitHub token.
  const e = eng({ binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  const st = await computeUpdateStatus(e, async () => {
    throw new GithubRateLimitError('ggml-org/llama.cpp')
  })
  assert.equal(st.error, 'rate_limited')
  assert.equal(st.latest, null)
  assert.equal(st.hasUpdate, false)
  assert.equal(st.comparable, false)
})

test('computeUpdateStatus: a non-rate-limit failure still reports offline', async () => {
  const e = eng({ binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  const st = await computeUpdateStatus(e, async () => {
    throw new Error('socket hang up')
  })
  assert.equal(st.error, 'offline')
})

test('fetchLatest: a TurboQuant release with no build for this machine reports no_release_asset, NOT offline', async (t) => {
  // Regression: the resolver returned '' when nothing fit, and computeUpdateStatus reported an
  // empty latest as 'offline' — telling the user their connection was broken when the real
  // answer was that the fork has no prebuilt for their hardware.
  const realFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = realFetch })
  globalThis.fetch = (async () => new Response('[]', { status: 200 })) as typeof fetch

  const e = eng({ binPath: '/root/engines/turboquant/build/bin/llama-server', version: 'b10298-2.0.0 (build 11426, commit cda0f9256)' })
  const st = await computeUpdateStatus(e)
  assert.equal(st.error, 'no_release_asset')
  assert.equal(st.latest, null)
  assert.equal(st.hasUpdate, false)
  assert.equal(st.comparable, false)
})

test('computeUpdateStatus: empty latest treated as offline (no false up-to-date)', async () => {
  const e = eng({ kind: 'vllm', version: 'vllm 0.11.2' })
  const st = await computeUpdateStatus(e, async () => '')
  assert.equal(st.latest, null)
  assert.equal(st.hasUpdate, false)
  assert.equal(st.error, 'offline')
})

test('computeUpdateStatus: unparseable latest → comparable false, not hasUpdate', async () => {
  const e = eng({ binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  const st = await computeUpdateStatus(e, async () => 'mystery-tag')
  assert.equal(st.latest, 'mystery-tag')
  assert.equal(st.hasUpdate, false)
  assert.equal(st.comparable, false)
})

test('computeUpdateStatus: no source → no_source error, no false latest', async () => {
  const e = eng({ binPath: '/opt/my/llama-server', version: 'b9608' })
  const st = await computeUpdateStatus(e, async () => 'b9999')
  assert.equal(st.latest, null)
  assert.equal(st.error, 'no_source')
  assert.equal(st.hasUpdate, false)
})

// ─── UpdateChecker cache: keeps last good answer over a later offline ─────────

test('UpdateChecker: an offline re-check keeps the prior successful status', async () => {
  const e = eng({ binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  let mode: 'ok' | 'fail' = 'ok'
  const checker = new UpdateChecker(async () => {
    if (mode === 'fail') throw new Error('offline')
    return 'b9761'
  })
  const first = await checker.check(e)
  assert.equal(first.latest, 'b9761')
  assert.equal(first.hasUpdate, true)

  mode = 'fail'
  const second = await checker.check(e)
  // Keeps the last real answer rather than flapping to "couldn't check".
  assert.equal(second.latest, 'b9761')
  assert.equal(second.hasUpdate, true)
  assert.equal(checker.get(e.id)?.latest, 'b9761')
})

test('UpdateChecker: forget drops the cached status of one engine only', async () => {
  const a = eng({ id: 'a', binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  const b = eng({ id: 'b', binPath: '/root/engines/llama.cpp-b9608-cuda/llama-server' })
  const checker = new UpdateChecker(async () => 'b9761')
  await checker.check(a)
  await checker.check(b)
  checker.forget('a')
  assert.equal(checker.get('a'), undefined)
  assert.equal(checker.get('b')?.latest, 'b9761')
})

test('UpdateChecker: forgetChanged drops a status whose engine was updated in place, and keeps the rest', async () => {
  const kobold = eng({ id: 'k', kind: 'koboldcpp', binPath: '/root/engines/koboldcpp/koboldcpp', version: 'v1.70' })
  const mlx = eng({ id: 'm', kind: 'mlx', version: 'mlx-lm 0.31.2' })
  const plain = eng({ id: 'p', binPath: '/opt/custom/llama-server', version: 'b1' })
  const checker = new UpdateChecker(async (src) => (src.ref === 'mlx-lm' ? '0.32.0' : 'v1.80'))
  for (const e of [kobold, mlx, plain]) await checker.check(e)
  assert.equal(checker.get('k')?.hasUpdate, true)
  // The update re-registered the same id with the new version (addKoboldcpp keeps the id).
  checker.forgetChanged([{ ...kobold, version: 'v1.80' }, mlx, plain])
  assert.equal(checker.get('k'), undefined)
  assert.equal(checker.get('m')?.hasUpdate, true)
  assert.equal(checker.get('p')?.error, 'no_source')
  // A pip version string compares by its stripped version, as the check recorded it.
  checker.forgetChanged([{ ...mlx, version: 'mlx-lm 0.32.0' }])
  assert.equal(checker.get('m'), undefined)
})

test('UpdateChecker: offline with no prior success caches the offline state', async () => {
  const e = eng({ kind: 'mlx', version: 'mlx-lm 0.31.2' })
  const checker = new UpdateChecker(async () => {
    throw new Error('offline')
  })
  const st = await checker.check(e)
  assert.equal(st.error, 'offline')
  assert.equal(st.latest, null)
})

// ─── scheduler idle gate (auto-apply only when not generating) ───────────────

/** Minimal Manager stub exposing only the surface engineIsIdle reads. */
function managerStub(state: string, activeRequests = 0): Manager {
  return {
    status: () => ({ state, err: null, port: 0, pid: 0, model: null, loadElapsedMs: 0 }),
    sessionStats: () => ({
      requests: 0, inputTokens: 0, outputTokens: 0, avgPromptTps: 0, avgGenTps: 0, sinceMs: 0, activeRequests,
    }),
  } as unknown as Manager
}

test('engineIsIdle: stopped/running-idle are idle; starting/stopping/generating are not', () => {
  assert.equal(engineIsIdle(managerStub('stopped')), true)
  assert.equal(engineIsIdle(managerStub('error')), true)
  assert.equal(engineIsIdle(managerStub('running', 0)), true)
  assert.equal(engineIsIdle(managerStub('running', 2)), false) // mid-generation
  assert.equal(engineIsIdle(managerStub('starting')), false)
  assert.equal(engineIsIdle(managerStub('stopping')), false)
})

// An `auto` engine whose new build fails its probe keeps the old one (the apply path's rollback), so the update stays
// offered, and every scheduler pass downloaded and probed the same build again, for as long as that version was the
// latest. A version that failed its probe is skipped until upstream publishes another; any other failure (offline, a
// rate limit) is retried on the next pass as before.
test('UpdateScheduler: a version whose auto-update failed its probe is not applied again; a newer one is', async () => {
  const tq = eng({ id: 'tq', updatePolicy: 'auto' })
  const other = eng({ id: 'other', updatePolicy: 'auto' })
  let latest = 'b200'
  const updates = {
    prune() {},
    checkAll: async () => {},
    get: () => ({ installed: 'b100', latest, hasUpdate: true, checkedAt: '', comparable: true }),
  } as unknown as UpdateChecker
  const applied: string[] = []
  const scheduler = new UpdateScheduler({
    store: {} as ConfigStore,
    registry: { list: () => ({ engines: [tq, other], activeEngineId: '' }) } as unknown as Registry,
    manager: managerStub('stopped'),
    updates,
    applyUpdate: async (e) => {
      applied.push(`${e.id}@${latest}`)
      if (e.id === 'tq') throw new ProbeError('probe_failed', 'Could not run the binary (--version and --help both failed).')
      throw new Error('could not query o/r releases: HTTP 503')
    },
  })
  await scheduler.runOnce()
  await scheduler.runOnce()
  assert.deepEqual(applied, ['tq@b200', 'other@b200', 'other@b200'], 'the probe failure is not retried; the outage is')
  latest = 'b300'
  await scheduler.runOnce()
  assert.deepEqual(applied.slice(3), ['tq@b300', 'other@b300'])
})

// Auto-tune stops its model between two probes, which engineIsIdle reads as idle (the manager is stopped there), so an
// `auto` engine's update was applied mid-run to the very engine being tuned: it stopped the probe it caught and swapped
// the build under the rest of the run. Only that engine waits; the next check after the run applies it.
test('UpdateScheduler: the engine auto-tune is running on is not auto-updated until the run ends; another engine is', async () => {
  const tuned = eng({ id: 'cuda', updatePolicy: 'auto' })
  const other = eng({ id: 'other', updatePolicy: 'auto' })
  let tuning: Engine | null = tuned
  const applied: string[] = []
  const scheduler = new UpdateScheduler({
    store: {} as ConfigStore,
    registry: { list: () => ({ engines: [tuned, other], activeEngineId: 'cuda' }) } as unknown as Registry,
    manager: managerStub('stopped'), // between two probes
    updates: {
      prune() {},
      checkAll: async () => {},
      get: () => ({ installed: 'b100', latest: 'b200', hasUpdate: true, checkedAt: '', comparable: true }),
    } as unknown as UpdateChecker,
    tuningEngine: () => tuning,
    applyUpdate: async (e) => { applied.push(e.id) },
  })
  await scheduler.runOnce()
  assert.deepEqual(applied, ['other'], 'the tuned engine is left alone; the other is updated')
  tuning = null // the run ended
  await scheduler.runOnce()
  assert.deepEqual(applied.slice(1), ['cuda', 'other'])
})

// A restart from a terminal keeps the old process as the keeper of its replacement (cli.ts becomeKeeper). stop() left
// the first pass, 30 s after start, pending: a restart within those 30 s had the keeper check, and perhaps apply an
// engine update, from the old process, beside the replacement's own scheduler.
test('UpdateScheduler: stop() also cancels the first pass, so a scheduler stopped by a restart runs no pass', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let passes = 0
  const scheduler = new UpdateScheduler({
    store: {} as ConfigStore,
    registry: { list: () => { passes++; return { engines: [], activeEngineId: '' } } } as unknown as Registry,
    manager: managerStub('stopped'),
    updates: { prune() {}, checkAll: async () => {}, get: () => undefined } as unknown as UpdateChecker,
    applyUpdate: async () => {},
  })
  scheduler.start()
  scheduler.stop()
  t.mock.timers.tick(24 * 60 * 60_000)
  assert.equal(passes, 0, 'no pass after stop()')
  scheduler.start()
  t.mock.timers.tick(30_000)
  assert.equal(passes, 1, 'started again, the first pass runs')
  scheduler.stop()
})

// ─── source-built engines (ADR-088): commit-hash update detection ─────────────

test('parseGitRepo: https / .git / trailing-slash variants → owner/repo', () => {
  assert.equal(parseGitRepo('https://github.com/owner/repo'), 'owner/repo')
  assert.equal(parseGitRepo('https://github.com/owner/repo.git'), 'owner/repo')
  assert.equal(parseGitRepo('https://github.com/owner/repo/'), 'owner/repo')
  assert.equal(parseGitRepo('http://github.com/owner/repo'), 'owner/repo')
  assert.equal(parseGitRepo('https://www.github.com/owner/repo'), 'owner/repo')
  assert.equal(parseGitRepo('github.com/owner/repo'), 'owner/repo')
  assert.equal(parseGitRepo('  https://github.com/AtomicBot-ai/atomic-llama-cpp-turboquant  '), 'AtomicBot-ai/atomic-llama-cpp-turboquant')
})

test('parseGitRepo: non-GitHub or malformed → null', () => {
  assert.equal(parseGitRepo('https://gitlab.com/owner/repo'), null)
  assert.equal(parseGitRepo('https://github.com/owner'), null) // no repo
  assert.equal(parseGitRepo('not a url'), null)
  assert.equal(parseGitRepo(''), null)
})

test('commitFromVersionString: pulls the first 7+ hex token, else empty', () => {
  assert.equal(commitFromVersionString('1 (0a635dc)'), '0a635dc')
  assert.equal(commitFromVersionString('version: x (abcdef1234)'), 'abcdef1234')
  assert.equal(commitFromVersionString('b9608'), '') // numeric build tag (too short / no commit)
  assert.equal(commitFromVersionString(''), '')
  assert.equal(commitFromVersionString('no hash here just words'), '')
})

test('resolveUpdateSource: sourceRepo takes precedence → source mode with branch + commit', () => {
  const src = resolveUpdateSource(
    eng({
      kind: 'llama-server',
      binPath: '/opt/my/llama-server',
      version: 'build (0a635dc)',
      sourceRepo: 'https://github.com/owner/repo.git',
      sourceBranch: 'main',
    }),
  )
  assert.deepEqual(src, { source: 'source', ref: 'owner/repo', branch: 'main', installed: '0a635dc' })
})

test('resolveUpdateSource: a commit-pinned source build has no update source (never "newer source · rebuild")', async () => {
  const pinned = eng({
    binPath: '/root/engines/build/ggml-org-llama.cpp-846e991ec3c7/build/bin/llama-server',
    version: '1 (846e991)',
    sourceRepo: 'https://github.com/ggml-org/llama.cpp',
    sourceCommit: '846e991ec3c7ccec49112ff2c5b00b710e5f551d',
  })
  assert.equal(resolveUpdateSource(pinned), null)
  const st = await computeUpdateStatus(pinned, async () => 'abcdef0123456789abcdef0123456789abcdef01')
  assert.equal(st.hasUpdate, false)
  assert.equal(st.error, 'no_source')
})

test('resolveUpdateSource: sourceRepo with no branch → empty branch (default branch)', () => {
  const src = resolveUpdateSource(
    eng({ binPath: '/opt/my/llama-server', version: '1 (0a635dc)', sourceRepo: 'https://github.com/owner/repo' }),
  )
  assert.equal(src?.source, 'source')
  assert.equal(src?.branch, '')
  assert.equal(src?.installed, '0a635dc')
})

test('resolveUpdateSource: non-GitHub sourceRepo falls through to existing behavior', () => {
  // A turboquant fork engine with a non-parseable sourceRepo keeps the fork release source.
  const src = resolveUpdateSource(
    eng({ binPath: '/root/engines/turboquant/llama-server', version: 'build b9000', sourceRepo: 'not-a-repo' }),
  )
  assert.equal(src?.source, 'github-release')
  assert.equal(src?.ref, 'AtomicBot-ai/atomic-llama-cpp-turboquant')
})

test('computeUpdateStatus: source mode — different sha → hasUpdate + rebuild', async () => {
  const e = eng({ binPath: '/opt/my/llama-server', version: 'build (0a635dc)', sourceRepo: 'https://github.com/owner/repo' })
  const st = await computeUpdateStatus(e, async () => '9f8e7d6c5b4a392817')
  assert.equal(st.installed, '0a635dc')
  assert.equal(st.latest, '9f8e7d6') // 7-char short sha
  assert.equal(st.hasUpdate, true)
  assert.equal(st.rebuild, true)
  assert.equal(st.comparable, true)
  assert.equal(st.error, undefined)
})

test('computeUpdateStatus: source mode — same short sha → up to date', async () => {
  const e = eng({ binPath: '/opt/my/llama-server', version: '1 (0a635dc)', sourceRepo: 'https://github.com/owner/repo' })
  const st = await computeUpdateStatus(e, async () => '0a635dcffffffff')
  assert.equal(st.hasUpdate, false)
  assert.equal(st.rebuild, true)
  assert.equal(st.comparable, true)
  assert.equal(st.latest, '0a635dc')
})

test('computeUpdateStatus: source mode — empty installed commit → no_source', async () => {
  // version carries only a numeric build tag → no commit hash to compare.
  const e = eng({ binPath: '/opt/my/llama-server', version: 'b9608', sourceRepo: 'https://github.com/owner/repo' })
  const st = await computeUpdateStatus(e, async () => '9f8e7d6c5b4a')
  assert.equal(st.installed, '')
  assert.equal(st.hasUpdate, false)
  assert.equal(st.error, 'no_source')
  assert.equal(st.comparable, false)
})

test('computeUpdateStatus: source mode — fetch throw → offline, no fabricated latest', async () => {
  const e = eng({ binPath: '/opt/my/llama-server', version: '1 (0a635dc)', sourceRepo: 'https://github.com/owner/repo' })
  const st = await computeUpdateStatus(e, async () => {
    throw new Error('getaddrinfo ENOTFOUND')
  })
  assert.equal(st.latest, null)
  assert.equal(st.hasUpdate, false)
  assert.equal(st.error, 'offline')
})

test('UpdateChecker.checkAll + prune', async () => {
  const a = eng({ id: 'a', kind: 'mlx', version: 'mlx-lm 0.1.0' })
  const b = eng({ id: 'b', kind: 'vllm', version: 'vllm 0.1.0' })
  const checker = new UpdateChecker(async (src: ResolvedSource) => (src.ref === 'mlx-lm' ? '0.2.0' : '0.1.0'))
  const all = await checker.checkAll([a, b])
  assert.equal(all.a.hasUpdate, true)
  assert.equal(all.b.hasUpdate, false)
  checker.prune(new Set(['a']))
  assert.equal(checker.get('a') !== undefined, true)
  assert.equal(checker.get('b'), undefined)
})


// ─── latestTagForInstalled: one resolver for BOTH check and apply ─────────────
// Regression: the check learned about build tags while the applier still asked for
// `releases/latest`, so the UI offered b10455 -> b10818 and the download then 404'd
// against v0.4.0 (a semver release that publishes no per-backend assets).

test('latestTagForInstalled: a b-tag install resolves the newest BUILD tag', async () => {
  const calls: string[] = []
  global.fetch = (async (url: string) => {
    calls.push(String(url))
    if (String(url).includes('/releases?')) {
      // Deliberately NOT in build-number order — releases come back newest-by-date.
      return new Response(JSON.stringify([
        { tag_name: 'v0.4.0' }, { tag_name: 'b10818' }, { tag_name: 'b10817' }, { tag_name: 'b9999' },
      ]), { status: 200 })
    }
    return new Response(JSON.stringify({ tag_name: 'v0.4.0' }), { status: 200 })
  }) as unknown as typeof fetch
  const tag = await latestTagForInstalled('ggml-org/llama.cpp', 'b10455')
  assert.equal(tag, 'b10818')
  assert.ok(calls.some((u) => u.includes('/releases?')), 'must list releases, not releases/latest')
})

test('latestTagForInstalled: a semver install still uses releases/latest', async () => {
  global.fetch = (async () =>
    new Response(JSON.stringify({ tag_name: '1.99.3' }), { status: 200 })) as unknown as typeof fetch
  assert.equal(await latestTagForInstalled('LostRuins/koboldcpp', '1.99.2'), '1.99.3')
})

test('latestTagForInstalled: falls back to releases/latest when no build tag exists', async () => {
  global.fetch = (async (url: string) => {
    if (String(url).includes('/releases?')) return new Response(JSON.stringify([{ tag_name: 'v1.0.0' }]), { status: 200 })
    return new Response(JSON.stringify({ tag_name: 'v1.0.0' }), { status: 200 })
  }) as unknown as typeof fetch
  assert.equal(await latestTagForInstalled('some/repo', 'b1'), 'v1.0.0')
})

// ─── release-installed engines (GitHub #276) ─────────────────────────────────

const RELEASE_ENGINE_PROVENANCE: ReleaseProvenance = {
  repo: 'PrismML-Eng/llama.cpp',
  tag: 'prism-b10770-6684606',
  asset: 'llama-prism-b10770-6684606-bin-win-cuda-13.3-x64.zip',
  assetKey: 'llama-bin-win-cuda-13.3-x64.zip',
  publishedAt: '2026-09-01T00:00:00Z',
  prerelease: false,
  companions: [],
}

function releaseEngine(partial: Partial<Engine> = {}): Engine {
  return eng({ release: RELEASE_ENGINE_PROVENANCE, ...partial })
}

test('resolveUpdateSource: release provenance wins over a source repo', () => {
  const e = releaseEngine({ sourceRepo: 'https://github.com/PrismML-Eng/llama.cpp' })
  assert.deepEqual(resolveUpdateSource(e), {
    source: 'release-asset',
    ref: 'PrismML-Eng/llama.cpp',
    installed: 'prism-b10770-6684606',
    release: RELEASE_ENGINE_PROVENANCE,
  })
})

test('compareVersions release-asset: a different tag is newer whatever its format', () => {
  assert.equal(compareVersions('release-asset', 'prism-b10770-6684606', 'prism-b10800-aaaa'), 'newer')
})

test('compareVersions release-asset: the same tag is equal', () => {
  assert.equal(compareVersions('release-asset', 'v0.4.7', 'v0.4.7'), 'equal')
})

test('computeUpdateStatus: a release engine with a newer tag reports a one-click update, not a rebuild', async () => {
  const st = await computeUpdateStatus(releaseEngine(), async () => 'prism-b10800-aaaa')
  assert.equal(st.hasUpdate, true)
  assert.equal(st.comparable, true)
  assert.equal('rebuild' in st, false)
})

test('computeUpdateStatus: a release engine whose fetch hit the rate limit reports rate_limited', async () => {
  const st = await computeUpdateStatus(releaseEngine(), async () => {
    throw new GithubRateLimitError('PrismML-Eng/llama.cpp')
  })
  assert.equal(st.error, 'rate_limited')
})

test('computeUpdateStatus: a release engine with no newer match stays up to date', async () => {
  const st = await computeUpdateStatus(releaseEngine(), async (src) => src.installed)
  assert.equal(st.hasUpdate, false)
  assert.equal(st.comparable, true)
})

test('parseGitRepo stays reachable from update.ts as the shared github-repo helper', () => {
  assert.equal(parseGitRepo('https://github.com/o/r.git'), 'o/r')
  assert.equal(parseGitRepo, parseGitRepoFromLeaf)
})

// A keep-N pool slot's gateway traffic is counted on the pool slot's own Manager (scalability review 1.5), so the
// primary reads idle while a pool slot generates. An update stops the pool slots on the engine it replaces, so it
// waits for those generations too, as it did while they were (wrongly) counted on the primary.
test('UpdateScheduler: no engine is auto-updated while a pool slot is generating', async () => {
  const e = eng({ id: 'cuda', updatePolicy: 'auto' })
  let poolBusy = true
  const updates = {
    prune() {},
    checkAll: async () => {},
    get: () => ({ installed: 'b100', latest: 'b200', hasUpdate: true, checkedAt: '', comparable: true }),
  } as unknown as UpdateChecker
  const applied: string[] = []
  const scheduler = new UpdateScheduler({
    store: {} as ConfigStore,
    registry: { list: () => ({ engines: [e], activeEngineId: '' }) } as unknown as Registry,
    manager: managerStub('stopped'),
    updates,
    poolGenerating: () => poolBusy,
    applyUpdate: async (x) => { applied.push(x.id) },
  })
  await scheduler.runOnce()
  assert.deepEqual(applied, [], 'held while the pool slot generates')
  poolBusy = false
  await scheduler.runOnce()
  assert.deepEqual(applied, ['cuda'])
})
