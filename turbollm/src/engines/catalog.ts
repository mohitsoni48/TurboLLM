// Engine catalog (ADR-044). A hardcoded, browsable list of engines the user can
// one-click install from the Engines screen — generalizing the llama.cpp backend
// picker (download.ts) into a list that also covers Python engines (vLLM, MLX).
//
// The list itself ships in app code and updates only with app releases (no live
// catalog server — offline-first, ADR-009). Concrete versions resolve at INSTALL
// time: GitHub Releases for binary engines, the latest pip release for Python ones.
//
// Provisioning is one of:
//   - 'github-release': download a prebuilt binary asset (llama.cpp official).
//   - 'pip':            uv-bootstrapped venv + `uv pip install <pkg>` (vLLM, MLX).
//   - 'builtin':        already provisioned by another path (the auto default).
//
// Honesty rule (project HARD RULE / ADR-012 ethos): an engine is only listed as
// installable when a real provisioning path exists. If NEITHER build-from-source
// NOR one-click install works yet, don't list it at all — a "coming soon, not
// actually installable" entry reads as a red flag, not awareness (ADR-239). Add
// the entry once a real path (either one) is built.

import { type BackendId, availableBackends } from './download'
import type { Arch } from './hardware'
import type { GpuVendor } from '../sysinfo/sysinfo'

export type ProvisionType = 'github-release' | 'pip' | 'builtin' | 'source'

// ─── Variant model (engine overhaul, Phase 1) ───────────────────────────────
// A catalog engine can ship several installable *variants* — one per hardware
// path (e.g. llama.cpp has cuda/rocm/sycl/vulkan/metal/cpu). Each variant
// declares the hardware it needs (HardwareReq); the matcher (compat.evaluate-
// Variant) decides whether the current box can run it. This is additive: every
// existing CatalogEngine field/export is unchanged and `variants` is optional.

export interface HardwareReq {
  platform?: NodeJS.Platform[]
  arch?: Arch[]
  gpuVendor?: GpuVendor[] // any-of
  backend?: BackendId
  minVramMb?: number
  /** Accepted but NOT enforced in v1 (tiered gating — we can't reliably detect
   *  compute capability yet). Kept on the type so future tiers can use it. */
  minCudaCC?: number
}

export interface EngineVariant {
  id: string
  label: string
  repo: string // OG repo (credit + source link)
  requires: HardwareReq
  stability: 'stable' | 'experimental'
  speed?: 'baseline' | 'fast' | 'fastest'
  backendId?: BackendId // set for official llama.cpp variants
  hasPrebuilt: boolean // false => "build it, then Add your own"
}

export interface CatalogEngine {
  /** Stable catalog id (not the registry engine id). */
  id: string
  /** Display name. */
  name: string
  /** Registry engine `kind` once installed ('llama-server' | 'vllm' | 'mlx'). */
  kind: string
  /** One-line description for the catalog card. */
  description: string
  /** How this engine is provisioned. */
  provision: ProvisionType
  /** Project homepage / docs. */
  homepage: string
  /** `owner/repo` for github-release provisioning (resolved at install time). */
  repo?: string
  /** Platforms the engine can RUN on (process.platform values). */
  platforms: NodeJS.Platform[]
  /** Maturity on the supported platforms. */
  support: 'stable' | 'experimental'
  /** API path to POST to in order to install (empty for backend-picker engines). */
  installEndpoint: string
  /** Listed for awareness but not yet installable (no real provisioning path). */
  comingSoon?: boolean
  /** Extra context shown under the card (support caveats, etc.). */
  note?: string
  /** Default branch for this repo (e.g. 'master' for llama.cpp, 'main' for most others).
    *  Pre-selects the branch in the dropdown AND is what a blank recorded branch means when a
    *  registered engine is matched to this card. Required for any unpinned build-from-source entry
    *  (catalog.test.ts): with none, the card sends no branch rather than guessing 'main'. */
  defaultBranch?: string
  /** Pin the build-from-source to an exact commit SHA (7-40 hex). Set when the entry needs a
    *  specific historical commit — e.g. one that a `patchUrl` was authored against. */
  sourceCommit?: string
  /** URL of a unified-diff patch applied on top of `sourceCommit` before compiling — for an
   *  architecture not yet in the repo's mainline (e.g. solar_open2). Requires `patchSha256`. */
  patchUrl?: string
  /** Pinned lowercase 64-char hex SHA-256 the downloaded `patchUrl` is verified against before
   *  it's applied (build-runner hard-fails on a mismatch). Set iff `patchUrl` is set. */
  patchSha256?: string
  /** Installable variants (one per hardware path). Optional: llama.cpp derives
   *  its variants at call time via llamaCppVariants(); other engines list them
   *  inline or leave undefined (handled in later phases). */
  variants?: EngineVariant[]
  /** True ONLY for the backend-picker `llama.cpp` entry (ADR-388). `installEndpoint: ''` is
   *  ambiguous — it also means "no real download path, build-from-source only" (Prism,
   *  BeeLlama, ik_llama.cpp, TurboQuant, solar-open2, `llama.cpp-cuda-linux`), and those
   *  entries WANT the generic sourceRepo-based "is a build of this repo already registered?"
   *  match in `/api/v1/engines/catalog` — it is their only installed/enabled signal. The base
   *  `llama.cpp` entry is different: its installed state comes entirely from the separate
   *  backend-build detection (`LlamaCppBackendRows`, the "Manage GPU builds" expander), so
   *  letting it ALSO claim the generic sourceRepo match stole a manually source-built plain
   *  `ggml-org/llama.cpp` binary's registry id into `matchedRegistryIds` — hiding it from BOTH
   *  the custom-engine card list AND the (non-existent, for this entry) manage-actions UI the
   *  generic match implies. Set true to opt this entry out of that generic match. */
  excludeFromSourceMatch?: boolean
  /** Offers "Install prebuilt" from the `repo`'s GitHub releases (ADR-453). Set only on entries whose
   *  release assets were verified runnable (ADR-239). */
  releaseInstall?: boolean
  /** The engine's server ends a chat reply at a short fixed length of its own when the request names none (mlx-lm's
   *  512 tokens, mlx-vlm's 2048), so a chat turn asks it for a length that fills the context (CHEF-C-114). */
  shortDefaultReplyLength?: true
}

// Maps each llama.cpp BackendId to the hardware it needs + how fast it is.
// We DERIVE the variant list from availableBackends() rather than hand-listing
// the 6 backends, so the catalog never drifts from download.ts.
const LLAMA_BACKEND_REQ: Record<BackendId, { requires: HardwareReq; speed: EngineVariant['speed'] }> = {
  cuda: { requires: { gpuVendor: ['nvidia'], backend: 'cuda' }, speed: 'fast' },
  rocm: { requires: { gpuVendor: ['amd'], backend: 'rocm' }, speed: 'fast' },
  sycl: { requires: { gpuVendor: ['intel'], backend: 'sycl' }, speed: 'baseline' },
  vulkan: { requires: { backend: 'vulkan' }, speed: 'baseline' }, // any GPU
  metal: { requires: { platform: ['darwin'], gpuVendor: ['apple'], backend: 'metal' }, speed: 'fast' },
  cpu: { requires: { backend: 'cpu' }, speed: 'baseline' }, // always ok
}

/** llama.cpp's variants for this OS/arch, derived from the official backend
 *  list (download.ts) so the two never diverge. */
export function llamaCppVariants(): EngineVariant[] {
  return availableBackends().map((b) => {
    const { requires, speed } = LLAMA_BACKEND_REQ[b.id]
    return {
      id: `llama.cpp-${b.id}`,
      label: b.label,
      repo: 'ggml-org/llama.cpp',
      requires,
      stability: 'stable',
      speed,
      backendId: b.id,
      hasPrebuilt: true,
    }
  })
}

const ALL: CatalogEngine[] = [
  {
    id: 'llama.cpp',
    name: 'llama.cpp',
    kind: 'llama-server',
    description:
      'The default GGUF engine. Pick the GPU backend that matches your hardware (CUDA, ROCm, Vulkan, Metal, CPU).',
    provision: 'github-release',
    homepage: 'https://github.com/ggml-org/llama.cpp',
    repo: 'ggml-org/llama.cpp',
    // 'android' included: upstream has no Android prebuilt (Bionic vs. glibc), so on Android
    // this flows through the same LlamaCppBackendRows UI but availableBackends() (download.ts)
    // resolves the archive from TurboLLM's OWN cross-compiled releases instead of upstream's —
    // see ANDROID_REPO there. GitHub #52 item 6 / ADR-390/391.
    platforms: ['win32', 'darwin', 'linux', 'android'],
    support: 'stable',
    // llama.cpp expands into the backend sub-picker (existing UI); it has no single
    // install endpoint of its own.
    installEndpoint: '',
    // Its installed state comes from the separate backend-build detection (LlamaCppBackendRows),
    // not the generic sourceRepo match below — see the field's own doc comment (ADR-388).
    excludeFromSourceMatch: true,
    defaultBranch: 'master',
  },
  {
    // Upstream publishes NO Linux CUDA prebuilt (download.ts availableBackends() — Linux
    // NVIDIA users get Vulkan from the main llama.cpp entry above). Now that the guided
    // build (ADR-100/build-runner.ts) runs on Linux too, offer official llama.cpp + CUDA
    // there as its own "build from source" card — same guided-build flow as ik_llama.cpp/
    // TurboQuant below, just pointed at the official repo. Windows/macOS never see this
    // (platforms:['linux']): Windows already gets a CUDA prebuilt, and macOS has no CUDA.
    id: 'llama.cpp-cuda-linux',
    name: 'llama.cpp (CUDA)',
    kind: 'llama-server',
    description:
      'Official llama.cpp compiled with CUDA for NVIDIA GPUs on Linux — no prebuilt is published upstream, so this uses the guided in-app build.',
    provision: 'github-release',
    homepage: 'https://github.com/ggml-org/llama.cpp',
    repo: 'ggml-org/llama.cpp',
    platforms: ['linux'],
    support: 'experimental',
    installEndpoint: '',
    note: 'Builds the official repo with -DGGML_CUDA=ON and bundles its CUDA runtime libraries next to the binary, so it runs standalone. Manages like any other engine afterward (rebuild on a newer commit, disable, delete).',
    defaultBranch: 'master',
    variants: [
      {
        id: 'llama.cpp-cuda-source',
        label: 'CUDA (NVIDIA) — build from source',
        repo: 'ggml-org/llama.cpp',
        requires: { platform: ['linux'], gpuVendor: ['nvidia'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: false,
      },
    ],
  },
  {
    // GitHub #52 item 6, "Android out-of-box support". Fallback / advanced path, now that the
    // main llama.cpp entry above carries a real Android prebuilt (TurboLLM's own NDK cross-
    // compile, ADR-391): this stays useful for an ABI CI doesn't publish (e.g. armeabi-v7a), a
    // llama.cpp commit newer than the last CI build, or Termux itself being unavailable/broken
    // for the hosted download. Building from source inside Termux with Termux's own clang
    // produces a Bionic-native binary directly, the same "no prebuilt → build it" treatment
    // ik_llama.cpp already gets below. Termux reports process.platform === 'android' (not
    // 'linux') — see sysinfo.ts and build-prereqs.ts for the other places that matters.
    id: 'llama.cpp-android-source',
    name: 'llama.cpp (Android / Termux, build from source)',
    kind: 'llama-server',
    description: 'Official llama.cpp, CPU-only, built from source inside Termux — the advanced/fallback path when the prebuilt above (llama.cpp entry) doesn\'t fit your device.',
    provision: 'github-release',
    homepage: 'https://github.com/ggml-org/llama.cpp',
    repo: 'ggml-org/llama.cpp',
    platforms: ['android'],
    support: 'experimental',
    installEndpoint: '',
    note: 'Run inside Termux (not the Android app store — get Termux from F-Droid or its GitHub releases). First install the toolchain: `pkg install git cmake clang`. Then use the guided build below. Real-device verified: toolchain install + partial compile confirmed live on a real Android 14 (4KB-page) emulator; a full clean build was not timed to completion in that session (GitHub #52 item 6).',
    defaultBranch: 'master',
    variants: [
      {
        id: 'llama.cpp-android-source-cpu',
        label: 'CPU — build from source',
        repo: 'ggml-org/llama.cpp',
        requires: { platform: ['android'] },
        stability: 'experimental',
        speed: 'baseline',
        hasPrebuilt: false,
      },
    ],
  },
  {
    // General-purpose build-from-source entry for official llama.cpp — cross-platform,
    // branch-aware. Unlike llama.cpp-cuda-linux (Linux-only CUDA) and llama.cpp-android-source
    // (Termux-only CPU), this works on every desktop OS and lets the user pick any branch.
    // Each branch builds into its own directory and registers as a separate engine
    // (e.g. Llama-main, Llama-my-feature). The main llama.cpp entry above handles the
    // prebuilt download path; this is the source-build complement.
    id: 'llama.cpp-source',
    name: 'llama.cpp (Build from Source)',
    kind: 'llama-server',
    description:
      'Official llama.cpp, compiled from source on your machine. Pick any branch — each becomes its own engine.',
    provision: 'github-release',
    homepage: 'https://github.com/ggml-org/llama.cpp',
    repo: 'ggml-org/llama.cpp',
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '',
    note:
      'No prebuilt binary. Select a branch below and TurboLLM clones + compiles it for you. '
      + 'Each branch you build becomes a separate engine (e.g. Llama-main, Llama-my-feature).',
    defaultBranch: 'master',
    variants: [
      {
        id: 'llama.cpp-source-branch',
        label: 'Build from source',
        repo: 'ggml-org/llama.cpp',
        requires: {},
        stability: 'experimental',
        speed: 'baseline',
        hasPrebuilt: false,
      },
    ],
  },
  {
    id: '1cat-vllm',
    name: '1Cat-vLLM',
    kind: 'vllm',
    description: 'OpenAI-compatible vLLM fork for NVIDIA Tesla V100 (Volta / SM70).',
    provision: 'pip',
    homepage: 'https://github.com/1CatAI/1Cat-vLLM',
    platforms: ['linux'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/vllm?variant=1cat',
    variants: [{
      id: '1cat-vllm-cu128',
      label: 'Tesla V100 (CUDA 12.8)',
      repo: '1CatAI/1Cat-vLLM',
      requires: { platform: ['linux'], arch: ['x64'], gpuVendor: ['nvidia'] },
      stability: 'experimental',
      hasPrebuilt: true,
    }],
    note: 'Installs the pinned Linux x86-64 release wheel for Python 3.12 and CUDA 12.8 in a separate environment. Needs glibc 2.38+ / GLIBCXX 3.4.30+ (e.g. Ubuntu 24.04); on older systems it installs but fails to load. Not updated automatically: delete and reinstall to pick up a newer pinned release.',
  },
  {
    id: 'strata',
    name: 'Strata',
    kind: 'strata',
    description: 'Runs GGUF models only Strata can load: the Qwen4 tiers, Qwen3.6-35B-A3B, Hy4-Flash and Inkling-2-Mini.',
    homepage: 'https://github.com/Niko1221/Strata',
    provision: 'github-release',
    repo: 'Niko1221/Strata',
    platforms: ['linux', 'darwin', 'win32'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/strata',
    variants: [
      { id: 'strata-cuda-windows', label: 'CUDA 12 / 13', repo: 'Niko1221/Strata', requires: { platform: ['win32'], arch: ['x64'], gpuVendor: ['nvidia'] }, stability: 'experimental', hasPrebuilt: true },
      { id: 'strata-cuda-linux', label: 'CUDA 12 / 13', repo: 'Niko1221/Strata', requires: { platform: ['linux'], arch: ['x64'], gpuVendor: ['nvidia'] }, stability: 'experimental', hasPrebuilt: true },
      { id: 'strata-metal', label: 'Metal', repo: 'Niko1221/Strata', requires: { platform: ['darwin'], arch: ['arm64'], gpuVendor: ['apple'] }, stability: 'experimental', hasPrebuilt: true },
    ],
    note: 'Pinned to Strata v0.2.30. Needs NVIDIA driver 575 or newer (the CUDA 13 build with 580+ on RTX 20 or newer), or Apple Silicon. Downloads about 2.5 to 3.5 GB of engines. The first load of a model checks it and writes Strata\'s run config under engines/strata/models/; the model file is not copied. Tools are not sent to Strata yet.',
  },
  {
    id: 'vllm',
    name: 'vLLM',
    kind: 'vllm',
    description:
      'High-throughput production server for safetensors / HF models, with an OpenAI-compatible API. Best for NVIDIA GPUs.',
    provision: 'pip',
    homepage: 'https://github.com/vllm-project/vllm',
    repo: 'vllm-project/vllm',
    // Listed on every platform but only stable on Linux + NVIDIA. We never hard-
    // block (ADR-044) — the install attempt fails loudly where unsupported.
    platforms: ['linux', 'darwin', 'win32'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/vllm',
    note: 'Officially supported on Linux + NVIDIA/CUDA. macOS is CPU-only experimental; Windows is unsupported upstream. Installs a multi-GB Python environment.',
    defaultBranch: 'main',
    // Classification-only variant (its pip install path is unchanged). Lets the
    // matcher/recommender reason about vLLM's fit on this box: Linux + NVIDIA.
    variants: [
      {
        id: 'vllm-cuda',
        label: 'CUDA (NVIDIA)',
        repo: 'vllm-project/vllm',
        requires: { platform: ['linux'], gpuVendor: ['nvidia'] },
        stability: 'experimental',
        speed: 'fastest',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'mlx',
    name: 'MLX',
    kind: 'mlx',
    shortDefaultReplyLength: true,
    description: "Apple's framework for fast inference on Apple Silicon, with an OpenAI-compatible server.",
    provision: 'pip',
    homepage: 'https://github.com/ml-explore/mlx-lm',
    repo: 'ml-explore/mlx-lm',
    platforms: ['darwin'],
    support: 'stable',
    installEndpoint: '/api/v1/engines/mlx',
    note: 'macOS (Apple Silicon) only.',
    defaultBranch: 'main',
    // Classification-only variant (its pip install path is unchanged). Lets the
    // matcher/recommender reason about MLX's fit on this box: macOS + Apple GPU.
    variants: [
      {
        id: 'mlx',
        label: 'Apple Metal',
        repo: 'ml-explore/mlx-lm',
        requires: { platform: ['darwin'], gpuVendor: ['apple'] },
        stability: 'stable',
        speed: 'fast',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'rapid-mlx',
    name: 'Rapid-MLX',
    kind: 'rapid-mlx',
    description:
      'A fast Apple-Silicon engine built on MLX with an OpenAI-compatible server — continuous batching and prompt caching.',
    provision: 'pip',
    homepage: 'https://github.com/raullenchai/Rapid-MLX',
    repo: 'raullenchai/Rapid-MLX',
    platforms: ['darwin'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/rapid-mlx',
    note: 'macOS (Apple Silicon) only. Loads the same MLX-format model directories as the MLX engine.',
    defaultBranch: 'main',
    variants: [
      {
        id: 'rapid-mlx',
        label: 'Apple Metal',
        repo: 'raullenchai/Rapid-MLX',
        requires: { platform: ['darwin'], gpuVendor: ['apple'] },
        stability: 'experimental',
        speed: 'fastest',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'mlx-vlm',
    name: 'MLX-VLM',
    kind: 'mlx-vlm',
    shortDefaultReplyLength: true,
    description:
      'Vision-language models (Qwen-VL, Gemma vision, LLaVA, SmolVLM, and others) on Apple Silicon via MLX, with an OpenAI-compatible server.',
    provision: 'pip',
    homepage: 'https://github.com/Blaizzy/mlx-vlm',
    repo: 'Blaizzy/mlx-vlm',
    platforms: ['darwin'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/mlx-vlm',
    note:
      'macOS (Apple Silicon) only. Loads the same MLX-format model directories as the MLX engine. ' +
      'Some architectures (e.g. Qwen-VL, SmolVLM) additionally need torch + torchvision, which are ' +
      'not installed automatically. If a model fails to load with a "missing image processor" ' +
      'error, locate the bootstrapped uv binary (find ~/.turbollm/engines/uv -name uv -type f) ' +
      'and run: <that uv path> pip install --python <this engine\'s venv>/bin/python torch torchvision. ' +
      'Tool/function calling is architecture-dependent: mlx-vlm only turns a `tools` array into ' +
      'real tool calls for the handful of chat templates it has a matching parser for. Other ' +
      'models accept the request without error but never call a tool (confirmed live on ' +
      'Qwen2.5-VL: its own /health reports "loaded_tool_parser": null).',
    defaultBranch: 'main',
    variants: [
      {
        id: 'mlx-vlm',
        label: 'Apple Metal',
        repo: 'Blaizzy/mlx-vlm',
        requires: { platform: ['darwin'], gpuVendor: ['apple'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'laya',
    name: 'Laya',
    kind: 'laya',
    description:
      'Runs Laya System One decision models (convaiinnovations/laya): typed yes/no, choice and score answers with calibrated probabilities, over POST /v1/systemone. CPU, NVIDIA or Apple GPU.',
    provision: 'pip',
    homepage: 'https://github.com/NandhaKishorM/laya',
    repo: 'NandhaKishorM/laya',
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/laya',
    note: 'Serves only Laya models, beside your chat model — it is never the active engine. Installs a Python environment with PyTorch (several GB with GPU support).',
    variants: [
      {
        id: 'laya',
        label: 'PyTorch (CPU, NVIDIA or Apple GPU)',
        repo: 'NandhaKishorM/laya',
        requires: { platform: ['win32', 'darwin', 'linux'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'sglang',
    name: 'SGLang',
    kind: 'sglang',
    description:
      'High-throughput production server for safetensors / HF models with fast prefix caching. OpenAI-compatible. NVIDIA GPUs on Linux.',
    provision: 'pip',
    homepage: 'https://github.com/sgl-project/sglang',
    repo: 'sgl-project/sglang',
    platforms: ['linux', 'darwin', 'win32'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/sglang',
    note: 'Officially supported on Linux + NVIDIA/CUDA 12+. macOS and Windows are unsupported upstream. Installs a multi-GB Python environment.',
    defaultBranch: 'main',
    variants: [
      {
        id: 'sglang-cuda',
        label: 'CUDA (NVIDIA)',
        repo: 'sgl-project/sglang',
        requires: { platform: ['linux'], gpuVendor: ['nvidia'] },
        stability: 'experimental',
        speed: 'fastest',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'litert-lm',
    name: 'LiteRT-LM',
    kind: 'litert-lm',
    description:
      "Google's on-device LLM runtime. Runs single-file .litertlm bundles (Gemma, Qwen3, Phi-4-mini, …) on the CPU or the GPU, behind an OpenAI-compatible server.",
    provision: 'pip',
    homepage: 'https://github.com/google-ai-edge/LiteRT-LM',
    repo: 'google-ai-edge/LiteRT-LM',
    platforms: ['win32', 'linux', 'darwin', 'android'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/litert-lm',
    note: 'Runs .litertlm models only (not GGUF). CPU or GPU. Native builds exist only for Windows x64, Linux x64/arm64, macOS Apple Silicon and Android. A small install — no torch or CUDA. The first load of a model can be slow (a minute or more). On Android it needs TurboLLM running inside Termux with `pkg install python`; the standalone Android app has no Python.',
    defaultBranch: 'main',
    variants: [
      {
        id: 'litert-lm-win-x64',
        label: 'Windows (x64)',
        repo: 'google-ai-edge/LiteRT-LM',
        requires: { platform: ['win32'], arch: ['x64'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
      {
        id: 'litert-lm-linux',
        label: 'Linux (x64 / arm64)',
        repo: 'google-ai-edge/LiteRT-LM',
        requires: { platform: ['linux'], arch: ['x64', 'arm64'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
      {
        id: 'litert-lm-android',
        label: 'Android (Termux, arm64 / x86_64)',
        repo: 'google-ai-edge/LiteRT-LM',
        requires: { platform: ['android'], arch: ['arm64', 'x64'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
      {
        id: 'litert-lm-mac-arm64',
        label: 'macOS (Apple Silicon)',
        repo: 'google-ai-edge/LiteRT-LM',
        requires: { platform: ['darwin'], arch: ['arm64'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'ik_llama.cpp',
    name: 'ik_llama.cpp',
    kind: 'llama-server',
    description:
      'A llama.cpp fork (ikawrakow) with CPU/GPU performance work, extra quant types, and adaptive DFlash speculative decoding. Ships llama-server but publishes no prebuilt binaries — build it, then add your own engine.',
    provision: 'github-release',
    homepage: 'https://github.com/ikawrakow/ik_llama.cpp',
    repo: 'ikawrakow/ik_llama.cpp',
    // Buildable on all three desktop OSes, but the fork ships NO prebuilt release assets
    // (verified: its releases are source-only). So it lists as "build it → Add your own
    // engine" with the repo link, and has NO install endpoint. The day it publishes
    // prebuilt llama-server archives, flip the variant's hasPrebuilt + add an endpoint.
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '',
    note: 'No prebuilt binaries are published. Build llama-server from the fork, then use "Add your own engine" to point TurboLLM at it — it runs on the standard llama-server path.',
    defaultBranch: 'main',
    variants: [
      {
        id: 'ik_llama.cpp-source',
        label: 'Build from source',
        repo: 'ikawrakow/ik_llama.cpp',
        // No hardware gate beyond "it's a llama-server build" — the user picks their own
        // backend when they compile it. hasPrebuilt:false drives the "build it" treatment.
        requires: {},
        stability: 'experimental',
        speed: 'baseline',
        hasPrebuilt: false,
      },
    ],
  },
  {
    id: 'llama.cpp-tq3',
    name: 'llama.cpp-tq3',
    kind: 'llama-server',
    description:
      'A llama.cpp fork (turbo-tan) that runs TurboQuant TQ3_1S/TQ3_4S model-weight GGUFs. Ships llama-server but publishes no prebuilt binaries — build it, then add your own engine.',
    provision: 'github-release',
    homepage: 'https://github.com/turbo-tan/llama.cpp-tq3',
    repo: 'turbo-tan/llama.cpp-tq3',
    // Same situation as ik_llama.cpp: the fork ships NO prebuilt release assets
    // (verified 2026-11-06: zero releases on the repo), so it
    // lists as "build it → Add your own engine" with NO install endpoint. If it ever
    // publishes prebuilt llama-server archives, flip the variant's hasPrebuilt and add
    // an endpoint.
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '',
    note: 'No prebuilt binaries are published. Build llama-server from the fork, then use "Add your own engine" to point TurboLLM at it — it runs on the standard llama-server path. TQ3_1S/TQ3_4S are model-weight formats; which backends accelerate them depends on how you build the fork, so check its README.',
    defaultBranch: 'main',
    variants: [
      {
        id: 'llama.cpp-tq3-source',
        label: 'Build from source',
        repo: 'turbo-tan/llama.cpp-tq3',
        // No hardware gate on listing — the user picks their own backend when they compile
        // (backend support for the TQ weight formats varies by build; the note says so). Same treatment as
        // ik_llama.cpp: hasPrebuilt:false drives the "build it" UI.
        requires: {},
        stability: 'experimental',
        speed: 'baseline',
        hasPrebuilt: false,
      },
    ],
  },
  {
    id: 'llamafile',
    name: 'llamafile',
    kind: 'llamafile',
    description:
      "Mozilla's single-file GGUF runtime (llama.cpp's server in one portable executable). Broadly portable — runs on any OS/arch.",
    provision: 'github-release',
    homepage: 'https://github.com/Mozilla-Ocho/llamafile',
    repo: 'Mozilla-Ocho/llamafile',
    // The release ships ONE Cosmopolitan APE binary that runs on every desktop OS/arch.
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/llamafile',
    note: 'Downloads one portable executable that bundles llama.cpp. GPU acceleration depends on your platform/drivers; falls back to CPU.',
    defaultBranch: 'main',
    variants: [
      {
        id: 'llamafile',
        label: 'Portable (any OS/GPU)',
        repo: 'Mozilla-Ocho/llamafile',
        // No hardware gate — the single binary runs everywhere (GPU where available, else CPU).
        requires: {},
        stability: 'experimental',
        speed: 'baseline',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'moshi-cpp', name: 'moshi.cpp', kind: 'moshi-cpp',
    description: 'Recorded speech in, a spoken answer and transcript out with PersonaPlex.',
    provision: 'source', platforms: ['linux', 'win32'], support: 'experimental',
    homepage: 'https://github.com/Codes4Fun/moshi.cpp',
    sourceCommit: 'f1fabbd14a506076d4d0a9755811598220ee9e13',
    installEndpoint: '/api/v1/engines/moshi',
    note: 'Windows x64 and Linux x64 only. Requires CMake and a C++ compiler. Uses CUDA if the local toolkit can build it, with CPU fallback. Select the PersonaPlex LM GGUF alongside its config, Mimi codec, tokenizer and NATF0 preset. PersonaPlex is NVIDIA\'s model, released under the NVIDIA Open Model License, which you accept before installing; it is based on Kyutai\'s Moshi (CC-BY-4.0). A GGUF conversion you download is still under NVIDIA\'s licence.',
    variants: [{ id: 'moshi-source', label: 'CPU / CUDA', repo: 'Codes4Fun/moshi.cpp', requires: { platform: ['win32','linux'], arch: ['x64'] }, stability: 'experimental', hasPrebuilt: false }],
  },
  {
    id: 'koboldcpp',
    name: 'KoboldCpp',
    kind: 'koboldcpp',
    description:
      'A single-binary GGUF runtime (wraps llama.cpp) with an OpenAI-compatible API. CUDA build on NVIDIA, portable Vulkan/CPU build elsewhere.',
    provision: 'github-release',
    homepage: 'https://github.com/LostRuins/koboldcpp',
    repo: 'LostRuins/koboldcpp',
    // KoboldCpp publishes raw binaries for Windows x64, Linux x64, and macOS arm64.
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/koboldcpp',
    note: 'Downloads a single KoboldCpp binary. The CUDA build is used on NVIDIA GPUs; the portable build (Vulkan/CPU) elsewhere. Windows/Linux are x64-only; macOS is Apple Silicon only.',
    defaultBranch: 'concedo',
    variants: [
      {
        id: 'koboldcpp-cuda',
        label: 'CUDA (NVIDIA)',
        repo: 'LostRuins/koboldcpp',
        requires: { platform: ['win32', 'linux'], arch: ['x64'], gpuVendor: ['nvidia'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
      {
        id: 'koboldcpp-portable',
        label: 'Vulkan / CPU (portable)',
        repo: 'LostRuins/koboldcpp',
        requires: { platform: ['win32', 'linux'], arch: ['x64'] },
        stability: 'experimental',
        speed: 'baseline',
        hasPrebuilt: true,
      },
      {
        id: 'koboldcpp-metal',
        label: 'Metal (Apple)',
        repo: 'LostRuins/koboldcpp',
        requires: { platform: ['darwin'], arch: ['arm64'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
    ],
  },
  {
    id: 'turboquant',
    name: 'TurboQuant',
    kind: 'llama-server',
    description:
      'llama.cpp fork with TurboQuant KV-cache compression (turbo2/3/4) and NextN self-speculative decoding for higher throughput and longer context.',
    provision: 'github-release',
    homepage: 'https://github.com/AtomicBot-ai/atomic-llama-cpp-turboquant',
    repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant',
    // A well-known llama.cpp fork. Each GitHub release carries prebuilts for every
    // platform/backend; download.ts turboquantCandidates picks the build (CUDA on NVIDIA,
    // else Vulkan/CPU; Metal on Apple Silicon) and resolveTurboquantRelease the release.
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '/api/v1/engines/turboquant',
    note: 'Prebuilt: macOS (Apple Silicon), Windows + Linux x64 (CUDA on NVIDIA, Vulkan otherwise), Linux arm64 (CUDA). Elsewhere, build llama-server from the fork, then use "Add your own engine".',
    defaultBranch: 'master',
    variants: [
      {
        id: 'turboquant-macos-metal',
        label: 'Metal (Apple)',
        repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant',
        requires: { platform: ['darwin'], gpuVendor: ['apple'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
      {
        id: 'turboquant-cuda',
        label: 'CUDA (NVIDIA)',
        repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant',
        requires: { platform: ['linux', 'win32'], gpuVendor: ['nvidia'] },
        stability: 'experimental',
        speed: 'fastest',
        hasPrebuilt: true,
      },
      {
        id: 'turboquant-vulkan',
        label: 'Vulkan (any GPU)',
        repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant',
        requires: { platform: ['linux', 'win32'], arch: ['x64'] },
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: true,
      },
      {
        // Catch-all for hardware with no self-contained prebuilt (Intel Macs; non-NVIDIA
        // arm64 Linux; etc.) → "build from source → Add your own engine".
        id: 'turboquant-source',
        label: 'Build from source',
        repo: 'AtomicBot-ai/atomic-llama-cpp-turboquant',
        requires: {},
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: false,
      },
    ],
  },
  {
    id: 'prism',
    name: 'Prism (llama.cpp fork)',
    kind: 'llama-server',
    description:
      'A llama.cpp fork tuned for 1-2 bit ternary/Bonsai models. Install a prebuilt from its releases, or build it from source.',
    provision: 'github-release',
    homepage: 'https://github.com/PrismML-Eng/llama.cpp',
    repo: 'PrismML-Eng/llama.cpp',
    // The fork publishes per-commit prebuilt archives (CUDA/Vulkan/ROCm × win/linux/macOS, same
    // naming convention as official llama.cpp). The release flow (ADR-453) now installs them;
    // the variants below stay build-from-source.
    releaseInstall: true,
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '',
    note: 'Proven on a ternary/Bonsai-class model at 200K context (Q2_0 + q8 KV).',
    defaultBranch: 'prism',
    variants: [
      {
        id: 'prism-source',
        label: 'Build from source',
        repo: 'PrismML-Eng/llama.cpp',
        requires: {},
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: false,
      },
    ],
  },
  {
    id: 'beellama',
    name: 'BeeLlama.cpp',
    kind: 'llama-server',
    description:
      'A llama.cpp fork adding variance-normalized KV-cache quantization (KVarN), a KV precision tail, and adaptive DFlash speculative decoding. Install a prebuilt from its releases, or build it from source.',
    provision: 'github-release',
    homepage: 'https://github.com/Anbeeld/beellama.cpp',
    repo: 'Anbeeld/beellama.cpp',
    // Also publishes a full prebuilt matrix (CUDA/ROCm/Vulkan/SYCL/CPU) in one normal release. The
    // release flow (ADR-453) now installs it, pinned to an exact stable tag to absorb the fork's
    // fast churn; the variants below stay build-from-source.
    releaseInstall: true,
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '',
    note: "The KVarN cache types (kvarn2...kvarn8, set via --cache-type-k/-v) show up directly in the KV cache type dropdown, but aren't in the auto-tune sweep yet — pick one manually.",
    defaultBranch: 'main',
    variants: [
      {
        id: 'beellama-source',
        label: 'Build from source',
        repo: 'Anbeeld/beellama.cpp',
        requires: {},
        stability: 'experimental',
        speed: 'fast',
        hasPrebuilt: false,
      },
    ],
  },
  {
    id: 'solar-open2',
    name: 'Solar Open 2 (patched llama.cpp)',
    kind: 'llama-server',
    description:
      "Upstage's Solar Open 2 (250B-A15B MoE) isn't in mainline llama.cpp yet — this builds official llama.cpp at a pinned commit with a community patch that adds the solar_open2 architecture, then runs it on the standard llama-server path.",
    provision: 'github-release',
    // Builds the OFFICIAL llama.cpp repo (like the prism/beellama build-from-source cards, no
    // real github-release asset is resolved) — pinned to the exact commit the patch was authored
    // against, then the checksum-verified patch is applied before compiling. The patch is an
    // INDEPENDENT community diff, NOT reviewed or endorsed by Upstage or upstream llama.cpp — same
    // fork-provenance honesty as the prism/beellama entries above (Honesty rule at the top).
    homepage: 'https://github.com/ggml-org/llama.cpp',
    repo: 'ggml-org/llama.cpp',
    sourceCommit: '846e991ec3c7ccec49112ff2c5b00b710e5f551d',
    patchUrl: 'https://huggingface.co/prometheusAIR/Solar-Open2-250B-GGUF/resolve/main/solar_open2-llama.cpp.patch',
    patchSha256: '998a9cef479d3b01f25e473793890b05b887a8ce85563431b3b053b14bb21fa8',
    platforms: ['win32', 'darwin', 'linux'],
    support: 'experimental',
    installEndpoint: '',
    note:
      'Unofficial: applies an independent community patch (not affiliated with or reviewed by Upstage or upstream llama.cpp) on top of a pinned llama.cpp commit, verified against a pinned SHA-256 before it is applied. This is a 250B-total / ~15B-active MoE — the upstream port was tested on workstation-class hardware (128GB DDR5 + a 96GB RTX PRO 6000), not a typical consumer box; GGUF quants run ~89 GiB (Q2_K) to 191 GiB (Q6_K), with IQ4_XS (~127 GiB) recommended. Two known quirks on this arch: pass -ub 512 or -ub 4096 (a batch size of -ub 2048 crashes with a CUDA illegal-memory-access), and add --no-mmap for any CPU-offloaded setup (mmap page-faulting collapses throughput ~10x on this port).',
    variants: [
      {
        id: 'solar-open2-source',
        label: 'Build from source (patched)',
        repo: 'ggml-org/llama.cpp',
        requires: {},
        stability: 'experimental',
        speed: 'baseline',
        hasPrebuilt: false,
      },
    ],
  },
]

/** The catalog as seen on this platform: engines runnable here, plus a per-entry
 *  `supportedHere` flag so the UI can dim ones that won't run on this OS.
 *
 *  Android is the one platform that gets the unsupported entries dropped outright rather than
 *  dimmed. On desktop, "vLLM — Linux only" is useful information: it tells a Windows user what
 *  they'd get on another machine, and the list is a comfortable browse. On a phone it's the
 *  opposite — the overwhelming majority of the catalog can never run there (founder call), so
 *  it reads as a wall of things that don't apply, burying the one or two that do. Revisit if
 *  Android ever gains more runnable engines. */
export function catalogForPlatform(platform: NodeJS.Platform = process.platform): Array<CatalogEngine & { supportedHere: boolean }> {
  const withSupport = ALL.map((e) => ({ ...e, supportedHere: e.platforms.includes(platform) && (e.id !== '1cat-vllm' || process.arch === 'x64') }))
  return platform === 'android' ? withSupport.filter((e) => e.supportedHere) : withSupport
}

/** Whether an engine of `kind` ends a chat reply at a short default length of its own (CatalogEngine.shortDefaultReplyLength). */
export function isShortDefaultEngineKind(kind: string): boolean {
  return ALL.some((e) => e.kind === kind && e.shortDefaultReplyLength === true)
}

/** Look up a single catalog entry by id. */
export function catalogEngine(id: string): CatalogEngine | undefined {
  return ALL.find((e) => e.id === id)
}
