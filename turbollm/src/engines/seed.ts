// Auto-provision a default engine on first run (ADR-024 + ADR-025). Detects the
// GPU vendor, downloads the fastest llama.cpp backend it supports, and registers
// it — trying the recommended backend, then Vulkan, then CPU if one won't probe.
// No-ops if any engine is already configured, or once it has seeded (Config.defaultEngineSeeded). Never throws.
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Registry } from './registry'
import type { ConfigStore } from '../config/config'
import type { ProvisionState } from './provision-state'
import { amdApuOnly, getSysInfo, nvidiaPreTuring, primaryVendor, type SysInfo } from '../sysinfo/sysinfo'
import { LLAMA_BUILD, fallbackChain, provisionBackend, recommendBackendId, type BackendId, type ProvisionProgress } from './download'
import { blocksEveryBuild } from './host-deps'
import { ProbeError } from './probe'

const VALID_BACKENDS: BackendId[] = ['cuda', 'rocm', 'sycl', 'vulkan', 'metal', 'cpu']

/** Installs and selects the default llama.cpp build on a first run only (Config.defaultEngineSeeded). It ran on every
 *  start that found no engine registered, so once the user had removed every engine (Disabled or Deleted the only one,
 *  or deleted a managed build's folder by hand, which the start unregisters) the next start registered the default
 *  build again, the one on disk or a fresh download, and selected it: the next automatic load ran on an engine the user
 *  never selected. An engine registered before this runs (Android's bundled ones) marks the seed as done too. */
export async function seedDefaultEngines(
  registry: Registry,
  enginesRoot: string,
  provision: ProvisionState,
  store: Pick<ConfigStore, 'snapshot' | 'update'>,
): Promise<void> {
  // Best-effort, as the seed never throws: a config that cannot be saved seeds again at the next start, as before.
  const markSeeded = () => {
    try {
      store.update((c) => { c.defaultEngineSeeded = true })
    } catch (e) {
      console.warn(`seed: could not record the first-run seed (${e instanceof Error ? e.message : e})`)
    }
  }
  if (registry.list().engines.length > 0) {
    if (!store.snapshot().defaultEngineSeeded) markSeeded()
    return
  }
  if (store.snapshot().defaultEngineSeeded) return

  const tag = LLAMA_BUILD
  const sys = getSysInfo()

  let chain: Awaited<ReturnType<typeof fallbackChain>>
  try {
    chain = fallbackChain(seedBackendId(sys), tag)
    console.log(seedChoiceLine(sys))
  } catch (e) {
    console.warn(`seed: ${e instanceof Error ? e.message : e}`)
    return
  }

  const onProgress = (id: string) => (p: ProvisionProgress) => {
    provision.progress(p.phase, p.pct, p.part, p.parts)
    const partTag = (p.parts ?? 1) > 1 ? ` (part ${p.part}/${p.parts})` : ''
    if (p.phase === 'downloading' && p.pct >= 0) {
      process.stdout.write(`\rseed: downloading ${id} engine${partTag} ${Math.round(p.pct * 100)}%   `)
    } else if (p.phase === 'extracting') {
      process.stdout.write(`\rseed: extracting ${id} engine${partTag}…            `)
    }
  }

  let lastError: string | undefined
  // Set when the last failure was this host, not the download: its message already says what to do.
  let hostProblem = false
  for (const backend of chain) {
    try {
      provision.start(backend.id, 'seed')
      const binPath = await provisionBackend(enginesRoot, backend, tag, onProgress(backend.id))
      process.stdout.write('\n')
      // registry.add() probes the binary; a GPU build with no runtime throws here.
      await registry.add(`llama.cpp ${tag} (${backend.id})`, binPath)
      markSeeded()
      provision.done()
      console.log(`seeded default engine: llama.cpp ${tag} (${backend.id})`)
      return
    } catch (e) {
      process.stdout.write('\n')
      lastError = e instanceof Error ? e.message : String(e)
      console.warn(`seed: ${backend.id} engine unavailable (${lastError})`)
      hostProblem = e instanceof ProbeError && !!e.details
      // A library every build needs (libgomp on a minimal server image), or a glibc too old for the build: the next
      // backend fails the same way, so stop here instead of downloading it. Anything else (libcuda on a box without
      // the NVIDIA driver, a network error) is this backend's own problem: try the next one, as before.
      if (e instanceof ProbeError && e.details && blocksEveryBuild(e.details)) break
    }
  }
  // Surface the real last-backend error alongside the generic message — a bare "could not
  // download" hides whether it was actually a network failure, a bad archive, or (Android's
  // real-world case) the download succeeding but the binary failing its post-download probe.
  // A host problem is not a download failure: its own message is the whole story.
  provision.fail(
    hostProblem && lastError
      ? `No default engine could be installed. ${lastError}`
      : `Could not download a default engine.${lastError ? ` [${lastError}]` : ' Check your connection or add one manually.'}`,
  )
  console.warn('seed: could not provision a default engine — add one manually in Settings.')
}

/** The backend the first-run seed tries first: the one recommended for this hardware, unless TURBOLLM_SEED_BACKEND sets
 *  it. */
export function seedBackendId(sys: SysInfo): BackendId {
  return forcedSeedBackend() ?? recommendBackendId(primaryVendor(sys), sys.gpus.length > 0, LLAMA_BUILD, amdApuOnly(sys), nvidiaPreTuring(sys))
}

/** What the seed logs about that choice. */
export function seedChoiceLine(sys: SysInfo): string {
  const backend = seedBackendId(sys)
  const requested = process.env.TURBOLLM_SEED_BACKEND
  if (forcedSeedBackend()) return `seed: TURBOLLM_SEED_BACKEND=${requested} → backend ${backend} (skipping live GPU detection)`
  const ignored = requested ? `ignoring TURBOLLM_SEED_BACKEND=${requested}, not one of ${VALID_BACKENDS.join(', ')}; ` : ''
  const gpus = sys.gpus.map((g) => g.name).join(', ') || 'none'
  return `seed: ${ignored}detected GPU vendor=${primaryVendor(sys)} (${gpus}) → backend ${backend}`
}

/** Escape hatch for environments where live GPU detection can't see the real target hardware — the main case is
 *  pre-baking a Docker image at build time (deploy/runpod/Dockerfile): `docker build` never has GPU passthrough, so
 *  detection always reports "no GPU" and would otherwise always pre-bake the CPU backend even for an image explicitly
 *  built for an NVIDIA GPU box. */
function forcedSeedBackend(): BackendId | undefined {
  return VALID_BACKENDS.find((id) => id === process.env.TURBOLLM_SEED_BACKEND)
}

/** The packaged Android app imports models into `<HOME>/models` (TurboLLM-Android ModelImport.kt; HOME is the app's
 *  files dir), so that folder is always one of the model folders there, added before the first scan. The app also
 *  registers it after an import, but that request can fail (the daemon still starting at first launch), and the
 *  imported models must not then sit in an unscanned folder. A no-op outside the packaged app, Termux included. */
export function ensureAndroidModelsDir(store: Pick<ConfigStore, 'snapshot' | 'update'>, env: NodeJS.ProcessEnv = process.env): void {
  if (!env.TURBOLLM_ANDROID_NATIVE_LIB_DIR) return
  const dir = join(homedir(), 'models')
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    return
  }
  if (store.snapshot().modelDirs.includes(dir)) return
  store.update((cfg) => {
    if (!cfg.modelDirs.includes(dir)) cfg.modelDirs.push(dir)
  })
}
