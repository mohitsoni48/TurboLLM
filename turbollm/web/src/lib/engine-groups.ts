// Engine grouping for the "Running now" hero dropdown (ADR-091). After updating
// llama.cpp (e.g. b9608 → b9736) the registry holds TWO entries, so the dropdown
// would show two near-identical "llama.cpp … (cuda)" rows. We instead group the
// registry into LOGICAL engines (one row each) and, when a logical engine has more
// than one installed variant, surface a second "version" dropdown to pick the build.
//
// Pure + framework-free so it is unit-testable on its own (imported by EnginesScreen).
import type { CustomEngineSource, Engine, ModelFormat } from './types'

/** A row of the Android app's in-app TurboLLM SDK (ADR-462). */
export function isSdkRow(e: Pick<Engine, 'kind'>): boolean {
  return e.kind === 'turbollm-sdk'
}

/** The SDK's LiteRT-LM row itself, by identity: which card and catalog copy it is. What loads on a row is asked by
 *  format instead ({@link readsOnlyLitert}). */
export function isSdkLitertRow(e: Pick<Engine, 'kind' | 'sdkEngine'>): boolean {
  return isSdkRow(e) && e.sdkEngine?.id === 'litert-lm'
}

/** A row that reads .litertlm and no GGUF: LiteRT-LM by what it loads (ADR-462), on desktop or in the app. */
export function readsOnlyLitert(formats: readonly ModelFormat[]): boolean {
  return formats.includes('litertlm') && !formats.includes('gguf')
}

/** The spawned CPU llama.cpp server the Android app registers for itself (engines/android-engines.ts). */
export const ANDROID_CPU_SERVER_NAME = 'llama-server-android'

/** Official llama.cpp builds auto-downloaded by TurboLLM live in
 *  `<config>/engines/llama.cpp-<tag>-<backend>/`. Matches EnginesScreen.isOfficialLlama. */
export function isOfficialLlama(binPath: string): boolean {
  return /[\\/]engines[\\/]llama\.cpp-/.test(binPath)
}

/** Normalize a git source repo (full URL or `owner/repo`) to lowercase `owner/repo`, so a
 *  fork identity can be compared regardless of URL form (`https://github.com/x/y`,
 *  `https://github.com/x/y.git`, or the bare `x/y`). `undefined` for engines with no
 *  `sourceRepo` (official auto-downloads, pip engines). */
export function repoSlug(sourceRepo: string | undefined): string | undefined {
  return sourceRepo
    ?.replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
}

/** PURE: MUST mirror the backend's registry.ts `customSourceKey` (and build-runner.ts's
 *  `normRepoUrl`, which it uses) exactly (down to the normalization steps) — this is used to
 *  look up a "Forget" request against the SAME record the backend keyed it under, and a
 *  mismatch here means the request silently matches nothing. Deliberately not built on
 *  `repoSlug` above, which normalizes slightly differently (no trailing-slash strip) — a
 *  divergence there wouldn't matter for its own display purpose but would break this identity
 *  match. */
export function customSourceKey(s: { sourceRepo?: string; sourceBranch?: string; sourceCommit?: string; binPath: string }): string {
  if (!s.sourceRepo) return s.binPath
  const normRepoUrl = s.sourceRepo
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^github\.com\//, '')
    // Trailing slash(es) BEFORE ".git", as the daemon's normRepoUrl does — the other order left
    // ".../llama.cpp.git/" as ".../llama.cpp.git", so "Forget" on such an entry matched nothing.
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
  return `${normRepoUrl}#${(s.sourceBranch ?? '').trim().toLowerCase()}#${(s.sourceCommit ?? '').trim().toLowerCase()}`
}

/** True when a live registered `Engine` corresponds to a recorded `CustomEngineSource` —
 *  i.e. the custom engine is currently ENABLED, not disabled. */
export function customSourceIsLive(source: CustomEngineSource, liveEngines: Engine[]): boolean {
  const key = customSourceKey(source)
  return liveEngines.some((e) => customSourceKey(e) === key)
}

/** True for the 1Cat-vLLM fork (kind 'vllm', version `1cat-vllm …`); mirrors src/engines/onecat-vllm.ts. */
export function isOneCatVllm(e: Pick<Engine, 'kind' | 'version'>): boolean {
  return e.kind === 'vllm' && (e.version ?? '').startsWith('1cat-vllm ')
}

/** A logical-engine grouping key. Engines that share a key collapse into one row.
 *  Each official llama.cpp BACKEND is its own engine (`'official-llama-<backend>'`, e.g.
 *  cuda/rocm) so the "Running now" dropdown lists them individually — the user switches
 *  among "llama.cpp (CUDA)", "llama.cpp (ROCm)", TurboQuant, … from there. Multiple builds
 *  of the SAME backend (after an update) still collapse into that backend's group. Pip
 *  engines share their kind; TurboQuant builds share `'turboquant'`; everything else is a
 *  distinct user-added engine (`'user:'+id`). */
export function engineGroupKey(e: Engine): string {
  if (isSdkRow(e) && e.sdkEngine) return `sdk:${e.sdkEngine.id}`
  if (isOfficialLlama(e.binPath)) {
    const backend = parseLlamaBuild(e.binPath)?.backend
    return backend ? `official-llama-${backend}` : 'official-llama'
  }
  if (isOneCatVllm(e)) return '1cat-vllm'
  if (e.kind === 'strata' || e.kind === 'koboldcpp' || e.kind === 'mlx' || e.kind === 'rapid-mlx' || e.kind === 'mlx-vlm' || e.kind === 'vllm' || e.kind === 'laya') return e.kind
  // A TurboQuant build built via "Add via git repo" (ADR-186) lands at
  // engines/build/atomic-llama-cpp-turboquant/…, not the auto-download layout the binPath
  // regex below matches — check sourceRepo first so both install paths collapse into one
  // group (and so a rebuild doesn't spawn a second, un-merged "TurboQuant" row).
  if (repoSlug(e.sourceRepo) === 'atomicbot-ai/atomic-llama-cpp-turboquant') return 'turboquant'
  if (/[\\/]engines[\\/]turboquant[\\/]/.test(e.binPath)) return 'turboquant'
  return `user:${e.id}`
}

const GROUP_LABEL: Record<string, string> = {
  'official-llama': 'llama.cpp',
  strata: 'Strata',
  koboldcpp: 'KoboldCpp',
  mlx: 'MLX',
  'rapid-mlx': 'Rapid-MLX',
  'mlx-vlm': 'MLX-VLM',
  vllm: 'vLLM',
  turboquant: 'TurboQuant',
  laya: 'Laya',
}

/** The engines the packaged Android app registers itself (turbollm engines/seed.ts), by their fixed registered names:
 *  `title` and `detail` head their Built-in card, `label` is their row in the "Running now" selector. Each is a
 *  user-added group (`user:<id>`), whose label fell back to that registered name, so the selector read
 *  "litert-lm-android" — and a model loads only on the engine the user selected, so that is a choice made there. */
export type EngineTitles = { title: string; detail: string; label: string }

/** A titles map with no prototype: it is looked up by any engine's name or SDK id, and one named "constructor" or
 *  "toString" would otherwise find Object's own function and read as a Built-in engine titled undefined. */
function titlesByName(titles: Record<string, EngineTitles>): Readonly<Record<string, EngineTitles>> {
  return Object.assign(Object.create(null) as Record<string, EngineTitles>, titles)
}

/** The spawned servers say "server", so none shares a label with an in-app SDK engine (ADR-462). */
export const BUNDLED_ENGINE_TITLES = titlesByName({
  [ANDROID_CPU_SERVER_NAME]: { title: 'llama.cpp server', detail: 'CPU · tools, images', label: 'llama.cpp server (CPU)' },
  'llama-server-android-vulkan': { title: 'llama.cpp server', detail: 'Vulkan GPU', label: 'llama.cpp server (Vulkan GPU)' },
  'litert-lm-android': { title: 'LiteRT-LM server', detail: 'CPU · GPU', label: 'LiteRT-LM server' },
})

/** The in-app TurboLLM SDK's engines (ADR-462), keyed by the id the SDK reports in `sdkEngine.id`. */
export const SDK_ENGINE_TITLES = titlesByName({
  'llama.cpp-cpu': { title: 'llama.cpp', detail: 'CPU', label: 'llama.cpp (CPU)' },
  'litert-lm': { title: 'LiteRT-LM', detail: 'CPU · GPU', label: 'LiteRT-LM' },
})

type TitledEngine = Pick<Engine, 'name' | 'kind' | 'sdkEngine'>

/** The Built-in card titles of an engine the Android app ships: an SDK row by its SDK id (an id this build does not
 *  know reads as the row's name, so a new SDK engine needs no web release), a spawned server by its registered name.
 *  Undefined for any other engine. */
export function bundledTitles(e: TitledEngine): EngineTitles | undefined {
  if (isSdkRow(e) && e.sdkEngine) {
    return SDK_ENGINE_TITLES[e.sdkEngine.id] ?? { title: e.name, detail: '', label: e.name }
  }
  return BUNDLED_ENGINE_TITLES[e.name]
}

/** The one label for a single engine row: the Android app's engines by their titles, any other by its own name. */
export function engineLabel(e: TitledEngine): string {
  return bundledTitles(e)?.label ?? e.name
}

/** Display label for a logical-engine group. Per-backend llama.cpp groups read as
 *  "llama.cpp (CUDA)"; the Android app's own engines by their titles; other
 *  user-added engines fall back to the engine's own name. */
export function groupLabel(key: string, members: Engine[]): string {
  if (key.startsWith('official-llama-')) {
    const backend = key.slice('official-llama-'.length)
    return `llama.cpp (${BACKEND_LABEL[backend] ?? backend.toUpperCase()})`
  }
  const first = members[0]
  return GROUP_LABEL[key] ?? (first ? engineLabel(first) : key)
}

const BACKEND_LABEL: Record<string, string> = {
  cuda: 'CUDA',
  rocm: 'ROCm',
  sycl: 'SYCL',
  vulkan: 'Vulkan',
  metal: 'Metal',
  cpu: 'CPU',
}

/** Parse the build tag + GPU backend from an official llama.cpp binPath, e.g.
 *  `…/engines/llama.cpp-b9736-cuda/…` → `{ tag: 'b9736', backend: 'cuda' }`. Null
 *  when the path isn't an official-build layout (forks, pip engines, …). */
export function parseLlamaBuild(binPath: string): { tag: string; backend: string } | null {
  const m = binPath.match(/llama\.cpp-([^/\\]+)-(cuda|rocm|sycl|vulkan|metal|cpu)/)
  if (!m) return null
  return { tag: m[1], backend: m[2] }
}

/** llama.cpp build number parsed from a tag like `b9736` → 9736. null when the tag
 *  carries no `b<digits>` (used to pick the "latest" member of a group). */
export function llamaBuildNumber(tag: string | undefined | null): number | null {
  if (!tag) return null
  const m = tag.match(/b(\d+)/)
  return m ? Number(m[1]) : null
}

/** Human variant label for ONE member of a group. Official builds read as
 *  `"b9736 · CUDA"`; other groups fall back to the engine's version (or name). */
export function variantLabel(e: Engine): string {
  const build = parseLlamaBuild(e.binPath)
  if (build) {
    const backend = BACKEND_LABEL[build.backend] ?? build.backend.toUpperCase()
    return `${build.tag} · ${backend}`
  }
  return e.version || e.name
}

/** A logical engine: one dropdown row collapsing 1+ registry members. */
export interface EngineGroup {
  key: string
  label: string
  members: Engine[]
  /** The member with the highest llama.cpp build number, when any tag parses; else
   *  null (the "latest" badge only renders when this is set). */
  latestId: string | null
}

/** The engine id within a group that is the newest build, or null when none of the
 *  members carry a parseable build number (e.g. pip/user engines). */
export function latestMemberId(members: Engine[]): string | null {
  let bestId: string | null = null
  let bestNum = -Infinity
  for (const e of members) {
    const build = parseLlamaBuild(e.binPath)
    const num = llamaBuildNumber(build?.tag)
    if (num != null && num > bestNum) {
      bestNum = num
      bestId = e.id
    }
  }
  return bestId
}

/** Group a flat registry list into logical engines, preserving first-seen order. */
export function groupEngines(engines: Engine[]): EngineGroup[] {
  const order: string[] = []
  const byKey = new Map<string, Engine[]>()
  for (const e of engines) {
    const key = engineGroupKey(e)
    let bucket = byKey.get(key)
    if (!bucket) {
      bucket = []
      byKey.set(key, bucket)
      order.push(key)
    }
    bucket.push(e)
  }
  return order.map((key) => {
    const members = byKey.get(key)!
    // Newest build first (e.g. b9754 before b9744) so the version dropdown reads latest→oldest;
    // members without a parseable build number keep their relative order at the end.
    const sorted = [...members].sort((a, b) => {
      const na = llamaBuildNumber(parseLlamaBuild(a.binPath)?.tag)
      const nb = llamaBuildNumber(parseLlamaBuild(b.binPath)?.tag)
      return (nb ?? -1) - (na ?? -1)
    })
    return { key, label: groupLabel(key, sorted), members: sorted, latestId: latestMemberId(sorted) }
  })
}

/** The member of a group to activate when the user picks the group: the currently-
 *  active member if it's in this group, else the latest build, else the first member. */
export function memberToActivate(group: EngineGroup, activeId: string | null): Engine | undefined {
  const active = group.members.find((e) => e.id === activeId)
  if (active) return active
  if (group.latestId) {
    const latest = group.members.find((e) => e.id === group.latestId)
    if (latest) return latest
  }
  return group.members[0]
}
