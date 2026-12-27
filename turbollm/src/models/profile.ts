// LoadProfile: per-model launch parameters, default derivation, VRAM-fit
// estimation, and the profile->llama-server arg mapping (spec 05). This
// productizes the hand-tuned models.json knowledge.
import { BUILTIN_MODEL_DEFAULT_CTX, BUILTIN_MODEL_DEFAULT_NGL, getModelProfile, type Capabilities, type Config, type DeepReadonly, type ModelDefaults } from '../config/config'
import { backendIdFromBinPath } from '../engines/update'
import { autoThreadCount, type SysInfo } from '../sysinfo/sysinfo'
import { DECODER_EMBED_ARCHS, type ModelEntry } from './scanner'
import { jevLaunchArgs, jevMaxModelLen, type JevInfo } from './jev'
import { FIT_TARGET_FLAG, fitByDefaultHost, pinWhereOffloadNumbersSet, planOffload } from './offload'

export interface Sampling {
  temp: number
  topP: number
  topK: number
  minP: number
  repeatPenalty: number
  presencePenalty: number
  frequencyPenalty: number
  /** Stop sequences: generation halts when any of these strings is produced. */
  stop: string[]
}

/** Per-engine multi-GPU split settings (ADR-054). Stored on the per-model profile;
 *  the knobs are engine-kind-specific, so each field maps to a different launch flag:
 *
 *  - llama.cpp / TurboQuant (mapped in {@link profileToArgs}):
 *      splitMode    → --split-mode {layer,row,none}
 *      tensorSplit  → --tensor-split a,b,…   (per-GPU proportions; empty = even)
 *      mainGpu      → --main-gpu N           (-1 = engine default)
 *  - vLLM (mapped in vllm.ts `vllmServerCommand`):
 *      tensorParallelSize → --tensor-parallel-size N  (1 = single GPU, vLLM default)
 *  - MLX: not applicable (Apple unified memory) — fields ignored.
 *
 *  The defaults are deliberately no-ops: 'layer' split with an empty tensorSplit and
 *  mainGpu -1 emit NO new flags, so llama.cpp keeps its built-in even layer-split
 *  across all visible GPUs, and tensorParallelSize 1 keeps vLLM single-GPU. The config
 *  only changes behavior when the user deviates. */
export interface GpuProfile {
  splitMode: 'layer' | 'row' | 'none'
  tensorSplit: number[]
  mainGpu: number
  tensorParallelSize: number
}

export function defaultGpu(): GpuProfile {
  return { splitMode: 'layer', tensorSplit: [], mainGpu: -1, tensorParallelSize: 1 }
}

/** LiteRT-LM load controls. The runtime has no partial GPU offload, so the one real choice is where the model runs:
 *    auto → the model's own: TurboLLM names no backend and the server takes the one the bundle declares (a GPU-only
 *           "artisan" decoder's GPU, a section's backend_constraint, else the runtime's CPU); see litertLmProfileToConfig
 *    cpu  → always CPU
 *    gpu  → always GPU, even when no GPU was detected (some platforms, Android/Termux, cannot report one to us
 *           although the runtime can use it). */
export interface LitertLmProfile {
  backend: 'auto' | 'cpu' | 'gpu'
}

export function defaultLitertLm(): LitertLmProfile {
  return { backend: 'auto' }
}

/** vLLM-specific load controls (F-027). vLLM is a full server with richer load-time config
 *  than llama.cpp — these map to its CLI flags in {@link vllmProfileToArgs}. Defaults are
 *  deliberate no-ops (match vLLM's own defaults) so a fresh profile emits no extra flags:
 *
 *    maxModelLen          → --max-model-len N            (0 = derive from the model config)
 *    gpuMemoryUtilization → --gpu-memory-utilization F   (0.90 = vLLM default; lower to share VRAM)
 *    maxNumSeqs           → --max-num-seqs N             (0 = vLLM default; concurrent sequences)
 *    dtype                → --dtype {auto,bfloat16,float16,float32}
 *    kvCacheDtype         → --kv-cache-dtype {auto,fp8}  (fp8 ~halves KV memory)
 *    enforceEager         → --enforce-eager              (skip CUDA graphs: less VRAM, slower)
 *    trustRemoteCode      → --trust-remote-code          (models that ship custom modelling code)
 *
 *  Tensor-parallel (multi-GPU shard count) stays on {@link GpuProfile.tensorParallelSize}. */
export interface VllmProfile {
  maxModelLen: number
  gpuMemoryUtilization: number
  maxNumSeqs: number
  dtype: 'auto' | 'bfloat16' | 'float16' | 'float32'
  kvCacheDtype: 'auto' | 'fp8'
  enforceEager: boolean
  trustRemoteCode: boolean
}

export function defaultVllm(): VllmProfile {
  return {
    maxModelLen: 0,
    gpuMemoryUtilization: 0.9,
    maxNumSeqs: 0,
    dtype: 'auto',
    kvCacheDtype: 'auto',
    enforceEager: false,
    trustRemoteCode: false,
  }
}

export interface LoadProfile {
  ctx: number
  ngl: number
  /** When true, omit `-ngl` entirely and let llama.cpp's own `-fit` memory-fitting logic (always
   *  active unless overridden) decide how many layers land on GPU vs CPU at load time, instead of
   *  the fixed `ngl` value. `ngl` is kept as the last manual value so switching back restores it.
   *  Absent / false on pre-feature profiles → unchanged existing behavior (always emit -ngl).
   *  Ignored for MoE models (see {@link profileToArgs}) — `nCpuMoeFit` is the real MoE offload
   *  control there. On by default on fit-by-default hosts (`fitByDefaultHost`) where the active
   *  engine probed `--fit`; `planOffload` checks the capability (the old 'Finding C' assumption is
   *  closed: an engine without `--fit` gets the pinned `ngl` instead of a possible CPU-only load). */
  nglFit?: boolean
  nCpuMoe: number
  /** Same idea as {@link nglFit}, for `--n-cpu-moe` (MoE expert CPU-offload count). llama.cpp's
   *  `-fit` handles MoE offload with a more granular per-tensor fractional strategy than the
   *  simple N-experts-on-CPU count this app exposes (live-verified: it can fit MORE onto the GPU
   *  than a coarse fixed count would), so omitting the flag can genuinely do better than a manual
   *  number. Absent / false → unchanged existing behavior. On by default on fit-by-default hosts
   *  (`fitByDefaultHost`) where the active engine probed `--fit`; `planOffload` checks the
   *  capability (the old 'Finding C' assumption is closed).
   *
   *  **For MoE models this ALSO suppresses `-ngl`** (see {@link profileToArgs}) — found
   *  2026-08-03 from a user-reported OOM crash: llama.cpp's `common_params_fit_params` (fit.cpp)
   *  throws the instant `-ngl` is explicit, before it ever reaches the MoE tensor-placement step,
   *  so leaving `-ngl` in place while only omitting `--n-cpu-moe` doesn't get a partial fit — it
   *  gets NO fit. `-fit` aborts, and the engine falls through to loading `-ngl` layers (every
   *  expert included) with zero MoE offload, an instant OOM on a VRAM-constrained card. Since the
   *  UI already hides the ngl slider for MoE whenever this is on (see ModelDetailDialog.tsx), that
   *  doesn't reintroduce the "dead slider" problem ADR-190 was guarding against. */
  nCpuMoeFit?: boolean
  parallel: number
  /** Pin this model's engine instance to a specific loopback port instead of the
   *  default 8081+ first-free walk (allocPort in manager.ts). 0/undefined = auto.
   *  Distinct from the main daemon port (6996/6997) — this is only the per-model
   *  llama-server/mlx/vllm/etc. child process's own port. Falls back to auto if the
   *  requested port is already taken. */
  port?: number
  kvUnified: boolean
  kvTypeK: string
  kvTypeV: string
  flashAttn: 'auto' | 'on' | 'off'
  /** KV cache location (llama.cpp --no-kv-offload). true (default) keeps the KV cache on the
   *  GPU next to the weights — fastest, and llama.cpp's own default. false emits
   *  --no-kv-offload, holding the KV cache in system RAM instead: frees VRAM for a larger model
   *  or longer context at the cost of speed. llama.cpp-only; ignored by mlx/vllm. May be absent
   *  on pre-feature saved profiles → treated as the GPU default (see {@link profileToArgs}). */
  kvOffload: boolean
  threads: number
  threadsBatch: number
  useMmproj: boolean
  mmprojGpu: boolean
  imageMaxTokens: number
  cacheReuse: number
  useJinja: boolean
  chatTemplateFile: string
  speculative: 'off' | 'mtp' | 'nextn' | 'draft' | 'dflash'
  mtpHeadPath: string
  draftModelPath: string
  sampling: Sampling
  /** Context overflow policy. 'shift' (default) is llama-server's built-in sliding
   *  window — oldest tokens are evicted while keeping `nKeep` tokens from the start.
   *  'keep' makes nKeep explicit (e.g. preserve the full system prompt).
   *  Mapped in {@link profileToArgs} via --n-keep. */
  contextOverflow: 'shift' | 'keep'
  /** Tokens to keep from the start of the context when shifting (--n-keep).
   *  Only applied when contextOverflow === 'keep' and nKeep > 0. */
  nKeep: number
  /** RoPE scaling type (--rope-scaling). 'none' = model-native; 'linear'/'yarn'
   *  extend context beyond the trained limit. Only emitted when not 'none'. */
  ropeScalingType: 'none' | 'linear' | 'yarn'
  /** RoPE base frequency override (--rope-freq-base). 0 = model native. */
  ropeFreqBase: number
  /** RoPE frequency scale override (--rope-freq-scale). 0 = model native. */
  ropeFreqScale: number
  /** Multi-GPU split settings (ADR-054). See {@link GpuProfile}. */
  gpu: GpuProfile
  /** vLLM-specific load controls (F-027). See {@link VllmProfile}. Ignored by llama.cpp/MLX. */
  vllm: VllmProfile
  /** LiteRT-LM load controls. See {@link LitertLmProfile}. Ignored by every other engine. */
  litertLm: LitertLmProfile
  /** GBNF grammar enforced at startup (--grammar). Empty string = no constraint.
   *  Power-user override for models that should always respond in a fixed format. */
  grammar: string
  extraArgs: string[]
  /** llama.cpp --batch-size (-b). Logical batch size for prompt processing. 0 / absent = engine
   *  default (2048). Larger values use more memory but can improve prompt-ingestion speed. */
  batchSize?: number
  /** llama.cpp --ubatch-size (-ub). Physical micro-batch size for prompt processing. 0 / absent =
   *  engine default (512). Must be ≤ batchSize. Tune alongside batchSize for throughput. */
  uBatchSize?: number
  /** Speculative-decoding draft window (GitHub #35) — applies to every active speculative
   *  mode (mtp/nextn/draft), not just `draft`. Max tokens the draft head proposes per step
   *  (--draft-max). Absent → 16 (the previous hardcoded default). */
  draftMax?: number
  /** Speculative-decoding draft window (GitHub #35) — applies to every active speculative
   *  mode (mtp/nextn/draft), not just `draft`. Min tokens drafted per step before
   *  verification (--draft-min). Absent → 1 (the previous hardcoded default). */
  draftMin?: number
  /** llama.cpp --load-mode (GitHub #222): how the weights are read off disk — currently
   *  `mmap` (upstream's default), `dio` (direct I/O, bypassing the OS page cache) or `read`.
   *  Empty/absent → the flag is not emitted at all, leaving the engine's own default, so an
   *  untouched profile launches exactly as it did before this field existed.
   *
   *  The accepted values are deliberately NOT modelled as a union here: the UI renders
   *  whatever this engine's own `--help` advertised ({@link Capabilities.flagInfo}, ADR-328),
   *  so an upstream rename or a fork's extra mode needs no change on our side. Older builds
   *  spell the same idea `-dio` (single-dash, so not capability-probeable — ADR-324); that
   *  spelling stays available through {@link LoadProfile.extraArgs}. */
  loadMode?: string
  /** llama.cpp --lazy-mode (spec 3 "Per-layer embeddings"): whether a large per-layer
   *  embedding table (Gemma 4 E-series, Qwen4) is read from disk row by row on demand (`on`),
   *  kept resident (`off`), or left to the engine's size threshold (`auto`). Empty/absent →
   *  the flag is not emitted, so an untouched profile launches exactly as before.
   *
   *  Same shape as {@link LoadProfile.loadMode} (ADR-415): the accepted values are NOT a union
   *  here — the UI renders what this engine's own `--help` advertised, so a rename or a fork's
   *  extra mode needs no change on our side. */
  lazyMode?: string
  /** llama.cpp --no-mmap (GitHub #222): read the whole file into memory instead of mapping
   *  it. Absent/false → not emitted (engine default, mmap on). Independent of the automatic
   *  ROCm + AMD-unified-APU workaround (GitHub #85 / ADR-324), which fires on its own; when
   *  both would apply, {@link profileToArgs} still emits the flag exactly once. */
  noMmap?: boolean
  /** llama.cpp --cache-ram: MiB of system RAM the server may spend keeping finished prompts so
   *  returning to an earlier conversation skips re-processing. Absent → not emitted, so the
   *  engine default (8192 MiB) applies and an untouched profile launches exactly as before.
   *  0 disables the prompt cache and hands that RAM back. Whole MiB only: llama.cpp's -1
   *  ("no limit") is deliberately not offered, being the opposite of what this control is for. */
  cacheRam?: number
  /** Provenance of a saved profile (spec 05 §3, 09 §1): 'bench' = written by the
   *  auto-tune runner, 'user' = hand-saved. Absent on heuristic/global defaults. */
  tunedBy?: 'bench' | 'user'
  /** A saved profile or preset that holds only what the user set (the model dialog sends and saves
   *  only the controls the user changed, auto-tune only those plus what it tuned): every field it
   *  carries is the user's, whatever its value. Absent on what earlier builds saved, which held the
   *  dialog's whole draft, the built-in defaults it was seeded with included: see
   *  {@link userSetProfile} for how those are read. */
  userSetOnly?: boolean
}

export type FitVerdict = 'fits' | 'tight' | 'overflow' | 'cpu' | 'unknown'

export interface VramFit {
  estMb: number
  totalVramMb: number
  pct: number
  verdict: FitVerdict
}

// Fallback only, used when the GGUF/config doesn't declare a real per-head dimension
// (ModelEntry.headDim === 0) — a common architecture default, not a universal one; GQA/MQA
// models with a decoupled head size (see ModelEntry.headDim's doc) diverge from it.
const HEAD_DIM = 128

function kvBytesPerElem(t: string): number {
  switch (t) {
    case 'f16': return 2
    case 'q8_0': case 'q8_1': return 1
    case 'q5_0': case 'q5_1': return 0.625
    case 'q4_0': case 'q4_1': case 'turbo4': return 0.5
    case 'turbo3': return 0.375
    case 'turbo2': return 0.25
    default: return 2
  }
}

export function defaultSampling(): Sampling {
  return { temp: 0.8, topP: 0.95, topK: 40, minP: 0.05, repeatPenalty: 1.0, presencePenalty: 0.0, frequencyPenalty: 0.0, stop: [] }
}

/** Is layer `i` a full-attention layer under a hybrid linear/SSM layout of stride N?
 *
 *  Convention: the LAST layer of each group of N, i.e. `(i + 1) % N === 0` — matching
 *  upstream's own `layer_types` derivation for these architectures (Qwen3-Next/Qwen3.5/
 *  Qwen3.6 build the list as "full_attention if (i+1) % full_attention_interval == 0
 *  else linear_attention"). For a block count that divides evenly by N — every real
 *  model observed so far — the offset only moves WHICH layers are full, not how many
 *  (64 blocks / interval 4 = 16 full layers either way), so the totals are robust to it;
 *  it matters only when a per-layer KV-head array has to be indexed alongside, and no
 *  observed model combines the two. */
function isFullAttentionLayer(i: number, interval: number): boolean {
  return (i + 1) % interval === 0
}

/** The hybrid stride to actually apply, or 0 for "no usable hybrid layout".
 *
 *  Rejects three ways the declaration can be unusable, all of which must fall back to the
 *  conservative all-layer estimate rather than to a partial one:
 *   - `<= 1`: interval 1 means every layer is full attention, i.e. the legacy formula.
 *   - `> blocks`: NO layer would satisfy `(i+1) % interval === 0`, so the loop in
 *     {@link kvCacheElems} would count zero layers and report a KV cache of ZERO bytes.
 *     That is the single worst failure mode this file can produce — it turns a real
 *     21 GB estimate into 12.8 GB and flips the verdict from `overflow` to `fits` on a
 *     16 GB card. Reachable without a malformed interval, too: `blocks` falls back to 1
 *     when `block_count` is missing or unparsed, and 1 < any real interval.
 *   - non-finite/non-integer: `%` against those yields NaN, which is never `=== 0`, so
 *     it degenerates to the same zero-layer count. */
function hybridInterval(m: ModelEntry, blocks: number): number {
  const interval = m.fullAttentionInterval ?? 0
  if (!Number.isInteger(interval) || interval <= 1 || interval > blocks) return 0
  return interval
}

/** Number of linear/SSM layers — layers that hold a small constant recurrent state
 *  instead of a growing KV cache. 0 whenever the layout isn't declared, which is the
 *  whole point: an undeclared layout must not be guessed at (see {@link kvCacheElems}). */
function linearLayerCount(m: ModelEntry): number {
  const blocks = m.blockCount || 1
  const interval = hybridInterval(m, blocks)
  if (interval === 0) return 0
  let n = 0
  for (let i = 0; i < blocks; i++) if (!isFullAttentionLayer(i, interval)) n++
  return n
}

/** Elements in the context-scaled KV cache for `ctx` tokens (ADR-216 addendum 2, ADR-223).
 *
 *  The old formula counted EVERY layer at FULL context. That is right for a plain dense
 *  transformer and badly wrong for the two families that no longer are:
 *
 *   - hybrid linear/SSM (Qwen3.5/3.6, Qwen3-Next): only every Nth layer keeps a growing
 *     KV cache; the rest hold a constant recurrent state — a ~4x over-count.
 *   - sliding-window (Gemma 3/4): most layers cap at a fixed window, and Gemma also uses
 *     a different head dim AND a different KV-head count on sliding vs global layers —
 *     measured up to an ~16x over-count.
 *
 *  Over-counting isn't cosmetic here: it pushes the fit verdict to "tight"/"overflow"
 *  and mis-drives auto-tune's headroom gate for a very popular model family.
 *
 *  DEGRADATION IS THE LOAD-BEARING PART. Every layout field is optional, and a model
 *  that declares none of them — the overwhelming majority: plain llama/mistral/qwen2
 *  dense architectures — takes the legacy branch below and gets bit-for-bit the number
 *  it got before. Crucially, a model with hybrid EVIDENCE but no declared layout (e.g.
 *  Qwen3-Coder-Next: ssm.* keys present, no full_attention_interval) also takes the
 *  legacy branch rather than a guessed interval. That deliberately over-counts by ~4x,
 *  because the failure modes are not symmetric: this estimate is user-facing (ADR-012)
 *  AND feeds auto-tune's headroom gate, so an under-estimate buys a failed load and a
 *  bad tune, while an over-estimate only costs a pessimistic verdict.
 *
 *  A sliding layer holds more than its window, though: llama.cpp sizes that cache
 *  `GGML_PAD(min(ctx, n_swa * (unified ? n_seq_max : 1) + n_ubatch), 256)`
 *  (llama-kv-cache-iswa.cpp) — room for the in-flight ubatch, and for every sequence's window
 *  when the cache is unified. `swaSeqs` is that sequence factor (the parallel count under a
 *  unified cache, else 1: a non-unified cache is one stream per sequence, which
 *  {@link profileKvElems} sizes and multiplies itself) and `ubatch` is --ubatch-size
 *  (llama.cpp's default 512).
 *
 *  Pure and exported for unit testing against the measured ground truth in
 *  profile.kv.test.ts. */
export function kvCacheElems(m: ModelEntry, ctx: number, swaSeqs = 1, ubatch = 512): number {
  const blocks = m.blockCount || 1
  const kvHeads = m.headCountKv || 8
  const headDim = m.headDim || HEAD_DIM

  // A per-layer array is honored only when it covers every layer. A short or mismatched
  // one is treated as absent rather than index-clamped: reading past its end would
  // silently substitute a smaller head count, i.e. under-count.
  const perLayerHeads =
    m.headCountKvPerLayer?.length === blocks ? m.headCountKvPerLayer : undefined

  // Sliding-window layout needs BOTH the per-layer pattern and the window size — a
  // pattern with no window has no cap to apply, so it isn't actionable on its own.
  const window = m.slidingWindow ?? 0
  const swaPattern =
    window > 0 && m.slidingWindowPattern?.length === blocks ? m.slidingWindowPattern : undefined
  const swaHeadDim = (m.headDimSwa ?? 0) > 0 ? (m.headDimSwa as number) : headDim

  // Hybrid layout, only when the stride is declared AND usable against this block count
  // — see hybridInterval for the strides that are rejected and why zeroing matters.
  const interval = hybridInterval(m, blocks)
  const hybrid = interval > 0 && swaPattern === undefined

  // Legacy path: nothing declared (or nothing actionable). Unchanged from before —
  // this is the branch essentially every model in the wild takes.
  if (swaPattern === undefined && !hybrid) return 2 * blocks * ctx * kvHeads * headDim

  const swaTokens = Math.ceil(Math.min(ctx, window * swaSeqs + ubatch) / 256) * 256
  let elems = 0
  for (let i = 0; i < blocks; i++) {
    // Linear/SSM layers keep no ctx-scaled cache at all; their constant state is
    // accounted for separately by ssmStateElems so it can't be scaled by ctx.
    if (hybrid && !isFullAttentionLayer(i, interval)) continue
    const sliding = swaPattern?.[i] === true
    const tokens = sliding ? swaTokens : ctx
    const heads = perLayerHeads?.[i] || kvHeads
    const dim = sliding ? swaHeadDim : headDim
    elems += 2 * tokens * heads * dim // ×2 for the K and V caches
  }
  return elems
}

/** Combined K+V cache elements a profile allocates, across all its sequences. A non-unified
 *  cache (llama.cpp without --kv-unified) is NOT `parallel` full-context caches: llama.cpp gives
 *  each of the `parallel` streams n_ctx_seq = pad256(ctx / parallel) cells (llama-context.cpp),
 *  so full-attention layers hold ctx cells in total, as with a unified cache, and only the
 *  per-stream sliding window is held once per stream. One sequence is one stream either way. */
export function profileKvElems(m: ModelEntry, p: Pick<LoadProfile, 'ctx' | 'parallel' | 'kvUnified' | 'uBatchSize'>): number {
  const seqs = Math.max(1, p.parallel)
  const ubatch = p.uBatchSize || 512
  if (p.kvUnified || seqs === 1) return kvCacheElems(m, p.ctx, seqs, ubatch)
  return kvCacheElems(m, Math.ceil(Math.floor(p.ctx / seqs) / 256) * 256, 1, ubatch) * seqs
}

/** Elements in the CONSTANT recurrent state held by linear/SSM layers — roughly
 *  `inner_size * (state_size + conv_kernel - 1)` per layer (the SSM state plus the
 *  causal-conv window). Derived from the model's own ssm.* metadata rather than a magic
 *  number, and deliberately NOT scaled by ctx: that's the entire point of a recurrent
 *  layer. Small but not zero — ~38.6M elements (~77 MB at f16) for Qwen3.6-27B's 48
 *  linear layers, which matches an independent analysis of that model.
 *
 *  0 unless the layout AND the dimensions are both declared, so it can never turn the
 *  conservative legacy estimate into a smaller one. */
export function ssmStateElems(m: ModelEntry): number {
  const layers = linearLayerCount(m)
  const inner = m.ssmInnerSize ?? 0
  const state = m.ssmStateSize ?? 0
  if (layers === 0 || inner <= 0 || state <= 0) return 0
  const conv = Math.max(1, m.ssmConvKernel ?? 1)
  return layers * inner * (state + conv - 1)
}

/** The VRAM budget a profile can use (ADR-054). A layer/row split — and the default —
 *  spreads the model across ALL detected GPUs, so the honest budget is their summed
 *  VRAM. 'none' restricts to a single GPU (mainGpu, else GPU 0). Single-GPU boxes are
 *  unaffected (the sum equals GPU 0). Profiles without a `gpu` field (old saved/bench
 *  profiles) fall back to the all-GPU sum — matching llama.cpp's default behavior. */
export function gpuBudgetMb(sys: SysInfo, p?: Pick<LoadProfile, 'gpu'>): number {
  if (sys.gpus.length === 0) return 0
  if (p?.gpu?.splitMode === 'none') {
    const idx = p.gpu.mainGpu >= 0 ? p.gpu.mainGpu : 0
    return sys.gpus[idx]?.vramMb ?? sys.gpus[0]?.vramMb ?? 0
  }
  return sys.gpus.reduce((sum, g) => sum + (g.vramMb || 0), 0)
}

/** Bytes of a model that can occupy GPU memory. The per-layer embedding table is a lookup the
 *  engine reads row by row from the file, so it never counts as GPU-resident weight. */
export function gpuCandidateBytes(m: ModelEntry): number {
  return Math.max(0, m.sizeBytes - (m.perLayerEmbdBytes ?? 0))
}

/** Estimate GPU memory use for a profile (spec 05 §6). Deterministic math — the
 *  only "numbers" we show pre-run; always labeled an estimate (ADR-012). */
export function estimateVram(p: LoadProfile, m: ModelEntry, sys: SysInfo): VramFit {
  const totalVramMb = gpuBudgetMb(sys, p)
  if (totalVramMb === 0) return { estMb: 0, totalVramMb: 0, pct: 0, verdict: 'cpu' }

  const sizeMb = gpuCandidateBytes(m) / 1e6
  const blocks = m.blockCount || 1
  const gpuFrac = m.moe
    ? 1 - 0.85 * (p.nCpuMoe / blocks)
    : Math.min(p.ngl, blocks) / blocks
  const weightsMb = sizeMb * Math.max(0, Math.min(1, gpuFrac))

  // Attention-layout-aware KV sizing (ADR-223): counts each layer for what it actually
  // caches instead of assuming every layer holds full context. Falls back to exactly the
  // old all-layer formula for any model that doesn't declare its layout — see kvCacheElems.
  // Already counts every sequence, unified or not — see profileKvElems.
  const kvElems = profileKvElems(m, p)
  // The linear/SSM layers' constant recurrent state. Sized at f32 (4 bytes) and NOT scaled by
  // --cache-type-k: llama.cpp keeps recurrent state unquantized, so applying the user's KV quant
  // here would under-count it. f32 rather than f16 is the deliberate, safer reading — this
  // estimate also drives auto-tune's headroom gate, where under-counting costs a failed load
  // while over-counting only costs a pessimistic verdict. Worth ~155 MB on a 27B, 0 on every
  // non-hybrid model.
  const ssmMb = (ssmStateElems(m) * 4) / 1e6
  // KV cache only counts against VRAM when it's offloaded to the GPU. With --no-kv-offload
  // (kvOffload === false) it lives in system RAM, so it adds nothing to the GPU estimate.
  // Absent on pre-feature profiles → treated as the GPU default.
  // kvCacheElems returns the COMBINED K+V element count (always ×2, identical shape for
  // both — see its own comment); halving it gives the K-only / V-only count so an
  // asymmetric quant (e.g. K=q8_0, V=q4_0) is weighted correctly instead of assuming V
  // matches K's byte width.
  const kvBytesMb = ((kvElems / 2) * kvBytesPerElem(p.kvTypeK) + (kvElems / 2) * kvBytesPerElem(p.kvTypeV)) / 1e6
  // The recurrent state is one cell per sequence whether or not the KV cache is unified
  // (llama.cpp's recurrent_rs_size = max(1, n_seq_max)), so it always scales with parallel.
  const kvMb = p.kvOffload === false
    ? 0
    : kvBytesMb + ssmMb * Math.max(1, p.parallel)

  // The mmproj file's on-disk size is a much closer proxy for its real VRAM footprint than
  // a flat guess (already-quantized weights load close to 1:1) — a measured ~15% overhead
  // for the vision encoder's activation/compute buffers on top of raw weight size roughly
  // matches llama.cpp's own reported worst-case mmproj estimate for a real 27B-VL model.
  const mmprojMb = p.useMmproj && p.mmprojGpu && m.mmprojPath ? (m.mmprojSizeBytes / 1e6) * 1.15 : 0
  const estMb = Math.round(weightsMb + kvMb + 800 + mmprojMb)
  const pct = estMb / totalVramMb
  const verdict: FitVerdict = pct <= 0.8 ? 'fits' : pct <= 0.95 ? 'tight' : 'overflow'
  return { estMb, totalVramMb, pct, verdict }
}

/** Where a DEFAULT profile loads given what the cards hold now ({@link placeOnFreeVram}). `default`: as it is (even
 *  layer split); `place`: on this gpu block; `nofit`: on no card or combination of them. */
export type FreeVramPlacement = { kind: 'default' } | { kind: 'place'; gpu: GpuProfile } | { kind: 'nofit' }

/** Headroom kept on every card beyond a profile's estimate: the estimate is a model, and another process (the desktop,
 *  ComfyUI) moves the card's use between the reading and the load. */
const PLACEMENT_RESERVE_MB = 512

/** Where an automatic profile loads when other engines already hold part of the cards (scalability review 4.7).
 *  deriveDefault sizes against the cards' TOTAL VRAM, so with keep-N > 1 the second to fourth model assumed empty cards
 *  and the third on 2x24 GB went ngl 99 onto full ones and ran out of memory, with room on the other card.
 *
 *  `usedMb`: each card's current use, index-aligned with `sys.gpus` (a reading of another length is not trusted). The
 *  even split stays whenever every card can take its share; failing that the card with the most free memory takes the
 *  model alone, then all cards share it in proportion to what each has free. Only the gpu block changes, so ADR-060's
 *  "each model uses its own profile's gpu block" holds: this chooses an automatic profile's block, and a block the user
 *  set is never passed here (gpuUserSet). A load in llama.cpp's fit mode (`opts.fit`, planOffload) is never placed: the
 *  fit reads each card's free memory itself, so it keeps its block, and is only reported `nofit` when the cards together
 *  have too little room for the pinned estimate, so ADR-460's single eviction still makes room. */
export function placeOnFreeVram(p: LoadProfile, m: ModelEntry, sys: SysInfo, usedMb: readonly number[], opts?: { fit?: boolean }): FreeVramPlacement {
  const n = sys.gpus.length
  if (n === 0 || p.ngl === 0 || usedMb.length !== n) return { kind: 'default' }
  const needMb = estimateVram(p, m, sys).estMb
  const freeMb = sys.gpus.map((g, i) => Math.max(0, (g.vramMb || 0) - usedMb[i] - PLACEMENT_RESERVE_MB))
  if (opts?.fit) return freeMb.reduce((a, b) => a + b, 0) >= needMb ? { kind: 'default' } : { kind: 'nofit' }
  if (freeMb.every((f) => f >= needMb / n)) return { kind: 'default' }
  const roomiest = freeMb.indexOf(Math.max(...freeMb))
  if (freeMb[roomiest] >= needMb) return { kind: 'place', gpu: { ...p.gpu, splitMode: 'none', tensorSplit: [], mainGpu: roomiest } }
  if (freeMb.reduce((a, b) => a + b, 0) >= needMb) return { kind: 'place', gpu: { ...p.gpu, splitMode: 'layer', tensorSplit: freeMb.map(Math.round), mainGpu: -1 } }
  return { kind: 'nofit' }
}

/** What each GPU is projected to hold, index-aligned with `sys.gpus`. */
export interface GpuSplitPlan {
  /** Layer count assigned to each GPU. */
  layers: number[]
  /** Projected VRAM use per GPU, in MB. */
  estMb: number[]
  /** Each GPU's projected use as a fraction of ITS OWN VRAM. */
  pct: number[]
  /** The worst card's verdict — a split is only as good as its fullest GPU. */
  verdict: FitVerdict
}

/** Share of an MoE layer's bytes that live in its expert tensors. Calibrated against measured
 *  dual-T4 loads of Qwen3.6-35B-A3B: at --n-cpu-moe 24 of 40 blocks the two cards came out at
 *  1707 / 14693 MiB, which solves to ~90% expert / ~10% attention per layer. `estimateVram`'s
 *  pooled math uses 0.85 for the same quantity; kept separate so tightening one doesn't silently
 *  move the other. */
const MOE_EXPERT_SHARE = 0.9

/** Fraction of a GGUF's on-disk bytes that actually becomes per-layer GPU weight. The rest is
 *  container overhead plus non-layer tensors (embeddings / output head) that don't ride the layer
 *  split. Calibrated the same way: 22.9 GB of Qwen3.6-35B-A3B at zero offload measured 10905 MiB
 *  on GPU0 over 20 of 40 layers, which back-solves to ~0.95. */
const GPU_WEIGHT_FRACTION = 0.95

/** Per-card fixed cost (CUDA context + compute buffers). Charged to every participating card,
 *  unlike estimateVram's single pooled 800 MB. */
const PER_GPU_OVERHEAD_MB = 300

/** Per-GPU VRAM projection for a multi-GPU split — the thing {@link estimateVram} cannot express.
 *
 *  estimateVram compares ONE scalar against the SUMMED pool, so a config that pins GPU1 at its
 *  ceiling while GPU0 sits nearly empty still reads as comfortably fitting: measured on 2x16 GB,
 *  --n-cpu-moe 24 put 1707 MB on GPU0 and 14693 MB on GPU1 — 16.4 GB against a 30.7 GB pool, or
 *  "53%, fits", while GPU1 was one step from OOM. The offload search then can't tell that the
 *  ceiling it keeps hitting is one card's, not the pool's, and backs off far further than needed
 *  (nCpuMoe 24 where 16 was reachable once the layers were placed by BYTES).
 *
 *  Why layer counts don't track bytes: `--n-cpu-moe N` strips the experts out of the FIRST N
 *  layers, leaving them ~10x lighter than the rest, while llama.cpp's default split divides by
 *  layer COUNT. Dense models have uniform layers and so are already balanced — this only bites
 *  MoE, which is most of what people run now. */
export function estimateVramPerGpu(p: LoadProfile, m: ModelEntry, sys: SysInfo): GpuSplitPlan {
  const n = sys.gpus.length
  if (n === 0) return { layers: [], estMb: [], pct: [], verdict: 'cpu' }

  const blocks = m.blockCount > 0 ? m.blockCount : 1
  const sizeMb = gpuCandidateBytes(m) / 1e6
  const perLayerMb = (sizeMb * GPU_WEIGHT_FRACTION) / blocks
  // Dense drops whole layers, so only `ngl` of them occupy VRAM.
  // MoE also honours `ngl` for the attention layers — lowering `ngl` frees GPU VRAM even
  // for MoE, so the estimate must not always report `blocks` as resident (otherwise `ngl=0`
  // reads "fits fully" while nothing is on the GPU). Expert layers move to CPU via
  // `--n-cpu-moe` and don't need VRAM.
  const residentLayers = Math.max(0, Math.min(p.ngl, blocks))
  const nCpuMoe = m.moe ? Math.max(0, Math.min(p.nCpuMoe, blocks)) : 0

  // Layers per GPU. splitMode 'none' pins everything to one card; otherwise honour tensorSplit's
  // proportions, falling back to llama.cpp's own even division.
  const layers = new Array<number>(n).fill(0)
  if (p.gpu?.splitMode === 'none' || n === 1) {
    layers[p.gpu && p.gpu.mainGpu >= 0 ? Math.min(p.gpu.mainGpu, n - 1) : 0] = residentLayers
  } else {
    const w = p.gpu?.tensorSplit?.length === n && p.gpu.tensorSplit.some((x) => x > 0)
      ? p.gpu.tensorSplit
      : new Array<number>(n).fill(1)
    const sum = w.reduce((a, b) => a + b, 0) || 1
    let placed = 0
    for (let i = 0; i < n; i++) {
      const take = i === n - 1 ? residentLayers - placed : Math.round((residentLayers * w[i]) / sum)
      layers[i] = Math.max(0, take)
      placed += layers[i]
    }
  }

  // KV rides along with the layer that owns it (llama.cpp allocates it per-layer on that device),
  // so it follows the same distribution as the weights and needs no placement of its own.
  const kvElems = profileKvElems(m, p)
  const kvTotalMb = p.kvOffload === false
    ? 0
    : (((kvElems / 2) * kvBytesPerElem(p.kvTypeK) + (kvElems / 2) * kvBytesPerElem(p.kvTypeV)) / 1e6)
      + ((ssmStateElems(m) * 4) / 1e6) * Math.max(1, p.parallel) // per sequence either way, as in estimateVram
  const kvPerLayerMb = kvTotalMb / Math.max(1, residentLayers)

  const mmprojMb = p.useMmproj && p.mmprojGpu && m.mmprojPath ? (m.mmprojSizeBytes / 1e6) * 1.15 : 0
  // Walk the layers in order so an MoE's light (expert-stripped) head lands on whichever cards
  // the split actually gives it — that asymmetry is the entire point of this function.
  const estMb = new Array<number>(n).fill(0)
  let idx = 0
  for (let g = 0; g < n; g++) {
    let mb = 0
    for (let k = 0; k < layers[g]; k++, idx++) {
      mb += m.moe && idx < nCpuMoe ? perLayerMb * (1 - MOE_EXPERT_SHARE) : perLayerMb
      mb += kvPerLayerMb
    }
    // Context + compute buffers land on every participating card, not once for the whole load.
    estMb[g] = Math.round(mb + (layers[g] > 0 ? PER_GPU_OVERHEAD_MB : 0) + (g === 0 ? mmprojMb : 0))
  }

  const pct = estMb.map((mb, g) => mb / Math.max(1, sys.gpus[g]?.vramMb ?? 0))
  const worst = Math.max(...pct)
  const verdict: FitVerdict = worst <= 0.8 ? 'fits' : worst <= 0.95 ? 'tight' : 'overflow'
  return { layers, estMb, pct, verdict }
}

/** Layer proportions that even out BYTES across the cards, for {@link GpuProfile.tensorSplit}.
 *
 *  Only meaningful when the layers themselves are uneven — i.e. MoE with `--n-cpu-moe` — and only
 *  worth emitting when a card would otherwise saturate while another idles. Measured: with both
 *  cards well short of their ceiling, rebalancing moved bytes around (7717/11303 -> 11369/7653)
 *  and changed throughput by 0.5%, i.e. nothing. The win is not the balance itself, it is that a
 *  balanced placement lets the offload search stop sooner (nCpuMoe 24 -> 16 on the same hardware,
 *  4.96 -> 5.82 tok/s), so callers should only reach for this when the split is the binding
 *  constraint. Returns [] when an even split is already right. */
export function deriveTensorSplit(p: LoadProfile, m: ModelEntry, sys: SysInfo): number[] {
  const n = sys.gpus.length
  if (n < 2 || !m.moe || p.gpu?.splitMode === 'none') return []
  const blocks = m.blockCount > 0 ? m.blockCount : 1
  const nCpuMoe = Math.max(0, Math.min(p.nCpuMoe, blocks))
  if (nCpuMoe === 0) return [] // uniform layers — llama.cpp's even split is already byte-balanced

  const light = 1 - MOE_EXPERT_SHARE
  const totalW = nCpuMoe * light + (blocks - nCpuMoe) * 1
  const vram = sys.gpus.map((g) => g.vramMb || 0)
  const vramSum = vram.reduce((a, b) => a + b, 0) || 1

  // Walk the layers in order, handing each card layers until it has its VRAM-proportional share
  // of the total weight. The light (expert-stripped) head is cheap, so the first card absorbs
  // many more layers than an even split would give it.
  const layers = new Array<number>(n).fill(0)
  let idx = 0
  let acc = 0
  for (let g = 0; g < n; g++) {
    const target = g === n - 1 ? Infinity : (totalW * vram[g]) / vramSum
    while (idx < blocks && (g === n - 1 || acc < target)) {
      acc += idx < nCpuMoe ? light : 1
      layers[g]++
      idx++
      if (g < n - 1 && acc >= target) break
    }
    acc = 0
  }
  if (layers.some((l) => l === 0)) return [] // degenerate — leave llama.cpp's default alone
  return layers
}

/** What LiteRT-LM uses for max_num_tokens when it is given none (engine_settings.cc: for an empty prompt, 4096 when the
 *  bundle's LlmMetadata declares no max_num_tokens). */
export const LITERT_RUNTIME_DEFAULT_CTX = 4096

/** The context a .litertlm runs at when the user set none: Settings > Model Defaults' context when the user changed it
 *  from the built-in one (a global setting of theirs), else the bundle's own default (LlmMetadata.max_num_tokens, or
 *  the runtime's 4096 when it declares none), never past the longest it takes. TurboLLM's llama.cpp heuristic
 *  (min(native, 8192), then the global 8192 materialized in every config) used to decide it for every bundle: 8192 for
 *  Qwen3-0.6B_dynamic, whose own default is 4096, and 8192 reported for bundles it could not size while the runtime
 *  clamped to their real limit. `defaults` absent: the bundle's own. */
export function litertLmAutoCtx(m: Pick<ModelEntry, 'nativeCtx' | 'defaultCtx'>, defaults?: Pick<ModelDefaults, 'ctx'>): number {
  const limit = m.nativeCtx > 0 ? m.nativeCtx : Infinity
  if (defaults && defaults.ctx > 0 && defaults.ctx !== BUILTIN_MODEL_DEFAULT_CTX) return Math.min(defaults.ctx, limit)
  return Math.min((m.defaultCtx ?? 0) > 0 ? m.defaultCtx! : LITERT_RUNTIME_DEFAULT_CTX, limit)
}

/** What LiteRT-LM samples with on CPU and GPU when the bundle declares no sampler of its own and the request sets none
 *  (engine_settings.cc): TOP_P with top_k 1 (greedy), top_p 0.95, temperature 1.0. */
export const LITERT_RUNTIME_DEFAULT_SAMPLER = { topK: 1, topP: 0.95, temp: 1.0 } as const

/** A .litertlm's automatic sampling: the bundle's own sampler (LlmMetadata.sampler_params, ModelEntry.sampler), else the
 *  runtime's default. It is what the model samples with while nothing is set, so it is what the model dialog and the
 *  thread settings show at rest; TurboLLM's llama.cpp defaults (0.8 / 0.95 / 40) stood there and are not what any
 *  LiteRT-LM model uses (Qwen3-0.6B's own: 0.6 / 0.95 / 20). A field the bundle leaves out of its sampler is the
 *  runtime's (top_k 0 when it sets a top_p and no top_k: no top-k limit). The other fields keep defaultSampling(). */
export function litertLmAutoSampling(m: Pick<ModelEntry, 'sampler'>): Sampling {
  const own = m.sampler
  return {
    ...defaultSampling(),
    temp: own ? own.temp ?? LITERT_RUNTIME_DEFAULT_SAMPLER.temp : LITERT_RUNTIME_DEFAULT_SAMPLER.temp,
    topP: own ? own.topP ?? LITERT_RUNTIME_DEFAULT_SAMPLER.topP : LITERT_RUNTIME_DEFAULT_SAMPLER.topP,
    topK: own ? own.topK ?? 0 : LITERT_RUNTIME_DEFAULT_SAMPLER.topK,
  }
}

/** Computed defaults for a model (spec 05 §3). NOT saved until the user saves. */
export function deriveDefault(m: ModelEntry, sys: SysInfo): LoadProfile {
  const hasGpu = sys.gpus.length > 0
  const base: LoadProfile = {
    ctx: m.format === 'litertlm' ? litertLmAutoCtx(m) : Math.min(m.nativeCtx || 8192, 8192),
    ngl: hasGpu ? 99 : 0,
    nCpuMoe: 0,
    parallel: 1,
    kvUnified: true,
    // Quantized KV by default on Android only: a phone's real budget is a few hundred MB once
    // the OS and the app itself are subtracted (see fitBudgetMb, web/src/lib/vram.ts), and the
    // KV cache is pure overhead on top of the weights — q4_0 cuts it to a quarter of f16's size
    // (kvBytesPerElem below), which is the difference between a usable context window and an
    // immediate OOM on this class of device. Desktop/other platforms keep f16 (llama.cpp's own
    // default, and quality-preserving) — this is deliberately NOT a global default change.
    // flashAttn: 'on' below is required for a quantized V cache to work at all in llama.cpp, and
    // is already the default here regardless of platform, so the combination is always valid.
    kvTypeK: sys.os.startsWith('android') ? 'q4_0' : 'f16',
    kvTypeV: sys.os.startsWith('android') ? 'q4_0' : 'f16',
    // Flash attention on by default — faster and lower KV memory on every modern
    // backend; gated by engine capability in profileToArgs so it's a safe default.
    flashAttn: 'on',
    // KV cache on the GPU by default (llama.cpp's own default — fastest). The user can
    // flip it to RAM to free VRAM; mapped to --no-kv-offload in profileToArgs.
    kvOffload: true,
    // CPU threads: 0 = auto, resolved to half the logical cores at launch
    // (profileToArgs) — leaves headroom for the OS; user-overridable via slider.
    threads: 0,
    threadsBatch: 0,
    useMmproj: m.vision,
    mmprojGpu: true,
    imageMaxTokens: 0,
    cacheReuse: 256,
    useJinja: m.hasChatTemplate,
    chatTemplateFile: '',
    // Enable NextN self-speculative decoding by default whenever the GGUF carries
    // a built-in head (`nextn_predict_layers` > 0) — free speed-up. Only actually
    // applied when the engine supports it (profileToArgs gates on --spec-type).
    speculative: m.nextnLayers > 0 ? 'nextn' : 'off',
    mtpHeadPath: '',
    draftModelPath: '',
    sampling: m.format === 'litertlm' ? litertLmAutoSampling(m) : defaultSampling(),
    contextOverflow: 'shift',
    nKeep: 0,
    ropeScalingType: 'none',
    ropeFreqBase: 0,
    ropeFreqScale: 0,
    gpu: defaultGpu(),
    vllm: defaultVllm(),
    litertLm: defaultLitertLm(),
    grammar: '',
    extraArgs: [],
    // Windows/Linux with a separate NVIDIA or AMD GPU: llama.cpp's own fit places the model (ADR-190 reversed for these
    // hosts). planOffload sends it only to an engine that probed --fit; the numbers below stay as the pinned fallback.
    // Every other host keeps the pinned default exactly (Android, Apple Silicon, unified memory: ADR-304/306/380).
    ...(fitByDefaultHost(sys) ? { nglFit: true, nCpuMoeFit: true } : {}),
  }

  // MoE: pick the smallest CPU-offload that fits ~85% of VRAM (spec 05 §3). The
  // budget spans all GPUs the default layer-split uses (ADR-054), so a multi-GPU
  // box keeps more experts on the GPU(s).
  if (m.moe && hasGpu && m.blockCount > 0) {
    const budget = gpuBudgetMb(sys, base) * 0.85
    base.nCpuMoe = m.blockCount
    for (let n = 0; n <= m.blockCount; n += 2) {
      if (estimateVram({ ...base, nCpuMoe: n }, m, sys).estMb <= budget) {
        base.nCpuMoe = n
        break
      }
    }
  }
  return base
}

/** Apply the global model defaults (spec 05 §3) on top of the built-in heuristics.
 *  Only the fields the user can set globally are overlaid; everything else keeps
 *  the per-model heuristic value. `ngl` is clamped to 0 when no GPU is present so a
 *  default tuned for a GPU box can't force layer offload on a CPU-only machine. */
function applyGlobalDefaults(base: LoadProfile, m: ModelEntry, sys: SysInfo, defaults?: ModelDefaults): LoadProfile {
  if (!defaults) return base
  const hasGpu = sys.gpus.length > 0
  // Honor the global ctx but never exceed the model's native context window. A .litertlm takes it only when the user
  // changed it (litertLmAutoCtx), and its own default otherwise.
  const nativeCap = m.nativeCtx
  return {
    ...base,
    ctx: m.format === 'litertlm'
      ? litertLmAutoCtx(m, defaults)
      : defaults.ctx > 0 ? (nativeCap > 0 ? Math.min(defaults.ctx, nativeCap) : defaults.ctx) : base.ctx,
    ngl: hasGpu ? defaults.ngl : 0,
    imageMaxTokens: defaults.imageMaxTokens ?? base.imageMaxTokens,
    kvTypeK: defaults.kvTypeK || base.kvTypeK,
    kvTypeV: defaults.kvTypeV || base.kvTypeV,
    ...(gpuLayersSetByUser(sys, defaults) ? { nglFit: false, nCpuMoeFit: false } : {}),
  }
}

/** Settings > GPU layers moved off 99 on a host whose default is llama.cpp's fit: that number is used as is, so the fit
 *  is off. Elsewhere the automatic profile carries no fit keys and none are added. */
function gpuLayersSetByUser(sys: SysInfo, defaults: ModelDefaults): boolean {
  return fitByDefaultHost(sys) && defaults.ngl !== BUILTIN_MODEL_DEFAULT_NGL
}

/** GitHub #221: normalise user-entered extra flags into real argv elements.
 *
 *  `extraArgs` is one-argv-element-per-entry, but every way a user can supply it (the
 *  chip input, the HTTP API, a hand-edited config.json) lets a whole `--flag value`
 *  string land in a SINGLE entry — which the engine then receives as one argument and
 *  cannot parse (the reporter saw it rendered as `"--load-mode dio"`, quoted because it
 *  really was one argument containing a space).
 *
 *  Splitting is deliberately gated so the function is idempotent — {@link resolveProfile}
 *  runs it on every load, over already-normalised saved profiles:
 *   - only an entry whose first non-space character is `-` is a split candidate, so a
 *     VALUE token that legitimately contains spaces (an unquoted `C:\my path\t.jinja`
 *     produced by an earlier pass) is never chopped in half on the next load;
 *   - and only when it has whitespace OUTSIDE quotes, so `--foo="a b"` (whose only space
 *     is quoted) is left verbatim rather than becoming a `-`-leading token with a space
 *     in it, which the next pass would then split.
 *  Single/double quotes group a value containing spaces and are stripped from the result;
 *  empty/whitespace-only results are dropped. An already-correct entry is returned as-is. */
export function tokenizeExtraArgs(entries: readonly string[] | undefined): string[] {
  const out: string[] = []
  for (const entry of entries ?? []) {
    if (typeof entry !== 'string') continue
    if (!needsTokenize(entry)) {
      if (entry.trim()) out.push(entry)
      continue
    }
    let cur = ''
    let quote: string | null = null
    for (const ch of entry) {
      if (quote) {
        if (ch === quote) quote = null
        else cur += ch
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (/\s/.test(ch)) {
        if (cur) out.push(cur)
        cur = ''
      } else {
        cur += ch
      }
    }
    if (cur) out.push(cur)
  }
  return out
}

/** True when an entry looks like a flag (`-…`) that has run-together arguments —
 *  i.e. whitespace outside of any quoted section. See {@link tokenizeExtraArgs}. */
function needsTokenize(entry: string): boolean {
  if (!entry.trimStart().startsWith('-')) return false
  let quote: string | null = null
  for (const ch of entry.trim()) {
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      return true
    }
  }
  return false
}

/** The profile a model loads with when the user has set nothing for it: the built-in heuristics with
 *  the global model defaults over them. What {@link resolveProfile} merges a saved profile and
 *  overrides onto, and what {@link userSetProfile} tells an earlier build's saved defaults apart by. */
export function automaticProfile(m: ModelEntry, sys: SysInfo, defaults?: ModelDefaults): LoadProfile {
  return applyGlobalDefaults(deriveDefault(m, sys), m, sys, defaults)
}

/** The profile the model dialog seeded its draft with before it saved only what the user set (the automatic profile of
 *  b0e8455): what a profile an earlier build saved holds where the user changed nothing, and so what
 *  {@link userSetProfile} reads such a profile against. The automatic profile itself, but for a .litertlm's context,
 *  which was the llama.cpp heuristic (min(Model Defaults, the bundle's KV length or `ekv` tag), the length read raw, a
 *  dynamic export's magic number included) where it is now the bundle's own default, and its sampling, which was
 *  llama.cpp's (defaultSampling) where it is now the bundle's: read against the new ones, every such profile's 8192 and
 *  0.8 / 0.95 / 40 / 0.05 would count as the user's choice. Earlier builds never seeded the Auto-fit flags, so the seed
 *  carries neither: a stored one is always the user's (ADR-190). */
export function legacySeedProfile(m: ModelEntry, sys: SysInfo, defaults?: ModelDefaults, auto = automaticProfile(m, sys, defaults)): LoadProfile {
  const { nglFit: _nglFit, nCpuMoeFit: _nCpuMoeFit, ...seed } = auto
  if (m.format !== 'litertlm') return seed
  const oldNative = m.ctxDynamic ? m.nativeCtx + 1 : m.nativeCtx
  const heuristic = Math.min(oldNative || 8192, 8192)
  const ctx = defaults && defaults.ctx > 0 ? (oldNative > 0 ? Math.min(defaults.ctx, oldNative) : defaults.ctx) : heuristic
  return { ...seed, ctx, sampling: defaultSampling() }
}

/** The groups {@link resolveProfile} merges key by key, so a user-set view keeps only their set keys. */
const NESTED_PROFILE_GROUPS = new Set(['sampling', 'gpu', 'vllm', 'litertLm'])

/** The offload numbers. An old whole draft keeps them in its view even when they equal the automatic profile: they are
 *  what keeps it loading pinned ({@link pinWhereOffloadNumbersSet}), and a view without them, saved again, would load with the fit. */
const OFFLOAD_NUMBERS = new Set(['ngl', 'nCpuMoe'])

function sameProfileValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The fields of a saved profile or preset the user set, against `auto` ({@link automaticProfile}).
 *
 *  A profile marked {@link LoadProfile.userSetOnly} (what this build's dialog, presets and auto-tune
 *  save) is the user's in every field it carries, so it is returned as it is. One saved before
 *  carries the model dialog's whole draft: the dialog was seeded from the resolved profile and every
 *  Save, and every Load with "Remember these settings" (on by default), stored all of it, so the
 *  built-in defaults it was seeded with (context 8192, GPU layers 99, the llama.cpp sampling
 *  0.8/0.95/40/0.05) sit there beside the one control the user moved. Such a profile's fields that
 *  equal the automatic profile are read as not set: a value equal to the default it was seeded with
 *  is all but always an untouched default, and treating it as the user's choice would put one fixed
 *  llama.cpp set over a model's own defaults (a LiteRT-LM bundle's context and sampler) for every
 *  user who once saved a backend. Nothing is lost by it: the stored file is never rewritten, a field
 *  read as not set takes the value it equals wherever the automatic one has not changed, every field
 *  that differs stays the user's, and moving the control again saves it as the user's for good. The
 *  offload numbers are the exception and always kept ({@link OFFLOAD_NUMBERS}).
 *  `tunedBy` is provenance, not a setting, and always kept; the marker itself is left out of the view. */
export function userSetProfile(saved: Partial<LoadProfile> | undefined, auto: LoadProfile): Partial<LoadProfile> | undefined {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return undefined
  const marked = saved.userSetOnly === true
  const autoFields = auto as unknown as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined || k === 'userSetOnly') continue
    if (marked || k === 'tunedBy' || OFFLOAD_NUMBERS.has(k)) {
      out[k] = v
      continue
    }
    if (NESTED_PROFILE_GROUPS.has(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      const autoGroup = (autoFields[k] ?? {}) as Record<string, unknown>
      const group: Record<string, unknown> = {}
      for (const [gk, gv] of Object.entries(v as unknown as Record<string, unknown>)) {
        if (gv !== undefined && !sameProfileValue(gv, autoGroup[gk])) group[gk] = gv
      }
      if (Object.keys(group).length > 0) out[k] = group
      continue
    }
    const same = k === 'extraArgs' && Array.isArray(v)
      ? sameProfileValue(tokenizeExtraArgs(v as string[]), tokenizeExtraArgs(auto.extraArgs))
      : sameProfileValue(v, autoFields[k])
    if (!same) out[k] = v
  }
  if (!marked) keepStoredFitChoices(saved, out)
  return out as Partial<LoadProfile>
}

/** An old whole draft's Auto-fit flag is the user's even when it equals the automatic profile's: the dialog never
 *  seeded one, so a stored boolean was set by hand. */
function keepStoredFitChoices(saved: Partial<LoadProfile>, view: Record<string, unknown>): void {
  for (const k of ['nglFit', 'nCpuMoeFit'] as const) {
    if (typeof saved[k] === 'boolean') view[k] = saved[k]
  }
}

/** The gpu block of a load is the user's: a request's `overrides`, or a saved profile that sets it
 *  ({@link userSetProfile}'s reading, so an earlier build's saved draft does not count for its untouched default). */
export function gpuUserSet(m: ModelEntry, sys: SysInfo, saved: Partial<LoadProfile> | undefined, overrides: Partial<LoadProfile> | undefined, defaults?: ModelDefaults): boolean {
  return !!overrides?.gpu || !!userSetProfile(saved, legacySeedProfile(m, sys, defaults))?.gpu
}

/** `b`'s user-set fields over `a`'s, the nested groups key by key (as {@link resolveProfile} merges them). */
export function mergeUserSet(a: Partial<LoadProfile> | undefined, b: Partial<LoadProfile> | undefined): Partial<LoadProfile> {
  const out: Record<string, unknown> = { ...(a ?? {}) }
  for (const [k, v] of Object.entries(b ?? {})) {
    if (v === undefined) continue
    const prev = out[k]
    out[k] = NESTED_PROFILE_GROUPS.has(k) && prev && typeof prev === 'object' && v && typeof v === 'object'
      ? { ...(prev as Record<string, unknown>), ...(v as unknown as Record<string, unknown>) }
      : v
  }
  return out as Partial<LoadProfile>
}

/** Merge heuristics <- global defaults <- saved <- overrides (field-level; sampling
 *  deep-merged). Precedence highest→lowest: per-request overrides > saved per-model
 *  profile > global model defaults > built-in heuristics (spec 05 §3). */
export function resolveProfile(
  m: ModelEntry,
  sys: SysInfo,
  saved?: Partial<LoadProfile>,
  overrides?: Partial<LoadProfile>,
  defaults?: ModelDefaults,
): LoadProfile {
  const base = automaticProfile(m, sys, defaults)
  // A saved profile counts for what the user set in it (userSetProfile): one an earlier build saved whole holds the
  // defaults of the day, which must not outrank what the model loads with now. The marker says how a stored profile is
  // to be read; it is not a launch setting, so the resolved profile never carries it. Overrides are a request's own.
  // A layer that sets an offload number loads pinned (offload.ts pinWhereOffloadNumbersSet); only here, never in a view or a save.
  const savedFields = pinWhereOffloadNumbersSet(userSetProfile(saved, legacySeedProfile(m, sys, defaults, base)) ?? {}, saved ?? {})
  const { userSetOnly: _overrideMarker, ...requestFields } = overrides ?? {}
  const overrideFields = pinWhereOffloadNumbersSet(requestFields)
  return {
    ...base,
    ...savedFields,
    ...overrideFields,
    sampling: { ...base.sampling, ...(savedFields.sampling ?? {}), ...(overrides?.sampling ?? {}) },
    // gpu is deep-merged like sampling so a partial override (or an old saved profile
    // missing some fields) keeps the rest of the defaults instead of going undefined.
    gpu: { ...base.gpu, ...(savedFields.gpu ?? {}), ...(overrides?.gpu ?? {}) },
    // vllm deep-merged for the same reason — old/partial profiles keep the defaults.
    vllm: { ...base.vllm, ...(savedFields.vllm ?? {}), ...(overrides?.vllm ?? {}) },
    litertLm: { ...base.litertLm, ...(savedFields.litertLm ?? {}), ...(overrides?.litertLm ?? {}) },
    // useMmproj has no UI control (only mmprojGpu — GPU-vs-CPU placement — is user-facing;
    // see ModelDetailDialog's "Vision encoder on GPU" toggle), so there is no legitimate way
    // for a saved profile or draft override to carry a meaningful `false` here. Forcing it to
    // track the model's own vision capability makes it self-healing: any profile saved with a
    // stale/incorrect useMmproj (e.g. auto-tune runs prior to the bench.ts fix that persisted
    // false) is corrected on the very next resolve, for every user, with no reset/migration
    // needed and no other tuned setting touched.
    useMmproj: m.vision,
    // GitHub #221: normalise run-together flags (`--load-mode dio` typed as one entry)
    // into real argv elements. Doing it here — after the merge, on the one path every
    // load goes through — heals already-saved profiles and hand-edited config.json with
    // no migration, and covers overrides/API callers that never touch the UI.
    extraArgs: tokenizeExtraArgs(overrides?.extraArgs ?? savedFields.extraArgs ?? base.extraArgs),
  }
}

/** The context window model `m` would ACTUALLY be loaded with on `engineId`, from its saved profile or
 *  pinned preset, as opposed to its `nativeCtx`, which is only the ceiling its metadata allows.
 *  Undefined when it has no profile for that engine (the caller then shows `nativeCtx`, as before).
 *
 *  TWO consumers need the identical answer, and they drifted the first time it was written in only
 *  one of them: the models API overlay (for the UI and for `turbollm launch`, which reads models over
 *  HTTP) and the daemon's post-load harness-config sync (which reads raw scanner entries). The sync
 *  then overwrote the launcher's correct value with `nativeCtx` on every load (measured live: pi
 *  advertised 131072 for `gpt-oss-120b` while its profile configures 32256), and a harness that
 *  believes a 4x-too-large window fills the context past what the engine allocated.
 *
 *  The resolved context ({@link resolveProfile}), not the stored field: a profile saved from the model
 *  dialog holds a context only when the user set one (userSetOnly), where an earlier build's held the
 *  automatic one too, so the stored field alone would advertise the ceiling for every model saved
 *  without touching Context. */
export function configuredCtx(cfg: DeepReadonly<Config>, m: ModelEntry, engineId: string, sys: SysInfo): number | undefined {
  if (!engineId) return undefined
  const saved = getModelProfile(cfg, m.key, engineId) as Partial<LoadProfile> | undefined
  if (!saved || typeof saved !== 'object') return undefined
  const ctx = resolveProfile(m, sys, saved, undefined, cfg.modelDefaults).ctx
  return Number.isFinite(ctx) && ctx > 0 ? ctx : undefined
}

/** GitHub #85 / ADR-324: llama.cpp on ROCm hangs loading large models on AMD unified-memory
 *  APUs (Strix Halo / gfx1151 confirmed; an open upstream llama.cpp/ROCm bug, not ours — see
 *  decision-log ADR-310). --no-mmap is a workaround the reporter confirmed fixes it alone.
 *  Upstream reports put the confirmed-safe ceiling at ~33GB and the confirmed-hang floor at
 *  ~60GB; 30GB was chosen (deliberately, not derived) to start the workaround a bit before the
 *  known-safe boundary rather than right at the edge of the unconfirmed 33-60GB gap. */
const ROCM_APU_NOMMAP_MIN_BYTES = 30 * 1024 ** 3

/** True when this load matches the GitHub #85 hang profile: a ROCm llama.cpp build (identified
 *  from the managed install dir naming, {@link backendIdFromBinPath}) on an AMD unified-memory
 *  GPU ({@link SysInfo.gpus}, ADR-310), loading a model at or above the threshold. `sys`/`binPath`
 *  are optional so every existing caller (tests, bench.ts fixtures) keeps working unchanged when
 *  it doesn't have them in scope — absence just means the gate never fires. */
function isRocmUnifiedApuLoad(m: ModelEntry, sys: SysInfo | undefined, binPath: string | undefined): boolean {
  if (!sys || !binPath) return false
  if (m.sizeBytes < ROCM_APU_NOMMAP_MIN_BYTES) return false
  if (backendIdFromBinPath(binPath) !== 'rocm') return false
  return sys.gpus.some((g) => g.vendor === 'amd' && g.unified)
}

/** llama.cpp stores `--cache-ram` in a 32-bit int, so a larger value fails the engine's startup. */
export const CACHE_RAM_MAX_MIB = 2_147_483_647

/** True for a usable `--cache-ram` size: whole MiB up to {@link CACHE_RAM_MAX_MIB}, with 0 meaning
 *  "prompt cache off". Takes `unknown` because a stored profile is client- or hand-edited JSON the
 *  compiler cannot vouch for. The ceiling also keeps `String(value)` free of exponent notation. */
export function isCacheRamMib(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= CACHE_RAM_MAX_MIB
}

/** Map a profile to llama-server args (spec 05 §8). The manager injects
 *  -m/--host/--port/--metrics/--no-webui; this returns everything else.
 *  Flags absent from the engine's capabilities are skipped (graceful degrade).
 *  `sys`/`binPath` are optional — only needed for the GitHub #85 ROCm+APU gate above. */
export function profileToArgs(
  p: LoadProfile,
  m: ModelEntry,
  caps: Capabilities,
  cores = 0,
  sys?: SysInfo,
  binPath?: string,
  offload?: { headroomMb?: number },
): string[] {
  const has = (flag: string) => caps.flags.length === 0 || caps.flags.includes(flag)
  const a: string[] = ['-c', String(p.ctx)]
  // Fit vs pinned offload is decided by offload.ts planOffload; its rules, in short:
  // - Fit omits -ngl (and, for MoE, --n-cpu-moe too: llama.cpp's fit throws the instant -ngl is explicit, ADR-325),
  //   only on an engine that probed --fit (an older build reads an absent -ngl as CPU-only: ADR-190 Finding C).
  //   A dense nglFit is ignored for MoE (Finding D): nCpuMoeFit is the MoE offload control.
  // - ngl 0 means no layers on the GPU (the slider, Settings' default, auto-tune's verdict): weights
  //   and KV cache stay in RAM. It is not "no GPU at all": llama.cpp still sets up the device (a
  //   compute buffer in VRAM), offloads large-batch work such as prompt processing to it (unless
  //   --no-op-offload), and loads the mmproj there (unless mmproj offload is off). It must be sent
  //   as an explicit `-ngl 0`: current llama.cpp reads an ABSENT -ngl as "auto" and fits the model
  //   onto the GPU anyway. Only where a GPU is detected, though: there a 0 is always a deliberate
  //   choice, since deriveDefault and the global defaults give 99 / the user's own value. With no
  //   detected GPU the 0 is merely deriveDefault's placeholder, and -ngl stays absent so a GPU the
  //   detection missed but the engine can use (Termux without vulkaninfo, a container without
  //   lspci) keeps offloading exactly as it does today.
  const gpuDetected = (sys?.gpus.length ?? 0) > 0
  const plan = planOffload(p, m, caps, { gpuDetected, headroomMb: offload?.headroomMb })
  if (plan.kind === 'pinned' && plan.ngl !== null) a.push('-ngl', String(plan.ngl))
  if (plan.kind === 'fit' && fitTargetAllowed(plan.fitTargetMb, caps, p.extraArgs)) a.push(FIT_TARGET_FLAG, String(plan.fitTargetMb))
  // Multi-GPU split (ADR-054). Defaults are no-ops: 'layer' + empty tensorSplit +
  // mainGpu -1 emit nothing, preserving llama.cpp's built-in even split across GPUs.
  const g = p.gpu
  if (g) {
    if (g.splitMode !== 'layer' && has('--split-mode')) a.push('--split-mode', g.splitMode)
    // tensor-split sets per-GPU proportions; meaningless for single-GPU 'none'.
    if (g.splitMode !== 'none' && g.tensorSplit.length > 0 && has('--tensor-split')) {
      a.push('--tensor-split', g.tensorSplit.join(','))
    }
    if (g.mainGpu >= 0 && has('--main-gpu')) a.push('--main-gpu', String(g.mainGpu))
  }
  // Always pin --parallel: omitting it makes llama-server auto-pick 4 slots,
  // quadrupling KV memory (seen in logs).
  if (has('--parallel')) a.push('--parallel', String(p.parallel))
  if (p.parallel > 1 && p.kvUnified && has('--kv-unified')) a.push('--kv-unified')
  // nCpuMoeFit: omit --n-cpu-moe so -fit's finer-grained MoE offload strategy decides instead.
  // Outside auto-fit, pass it explicitly whenever -ngl is ALSO explicit (the pinned plan's nCpuMoe
  // is non-null exactly then — the same gate as the -ngl push above) — including 0 — found 2026-08-06 from a live BeeLlama.cpp repro:
  // omitting --n-cpu-moe (on the old assumption that "0" and "absent" are equivalent) while -ngl
  // is explicit leaves it ambiguous whether the engine should auto-fit its own placement or use
  // exactly 0 CPU offload. BeeLlama's fork runs an implicit fit pass whenever --n-cpu-moe is
  // absent, which then aborts on seeing -ngl already pinned ("n_gpu_layers already set by user to
  // N, abort") and falls through to loading every expert on GPU with no real offload — silently
  // spilling to system RAM instead of erroring, so auto-tune's own nCpuMoe=0 search candidate can
  // look like it fits when it doesn't. Gating on an explicit -ngl (not unconditional) matters: when
  // -ngl is absent (ngl 0 with no detected GPU) there's no -ngl on the command line to collide
  // with, so forcing --n-cpu-moe 0 there would needlessly suppress a fit pass that runs cleanly
  // on its own.
  if (plan.kind === 'pinned' && plan.nCpuMoe !== null && has('--n-cpu-moe')) a.push('--n-cpu-moe', String(plan.nCpuMoe))
  // Emit a non-default KV cache type only when the engine supports the VALUE, not just
  // the --cache-type-k FLAG: e.g. TurboQuant's turbo2/3/4 must NOT leak into a standard
  // llama.cpp / llamafile engine (which has the flag but rejects the value → launch fails).
  // The probe captures the supported set in caps.kvTypes; empty/unknown → only f16 is safe.
  const kvOk = (t: string) => caps.kvTypes.includes(t)
  if (p.kvTypeK !== 'f16' && has('--cache-type-k') && kvOk(p.kvTypeK)) a.push('--cache-type-k', p.kvTypeK)
  if (p.kvTypeV !== 'f16' && has('--cache-type-v') && kvOk(p.kvTypeV)) a.push('--cache-type-v', p.kvTypeV)
  if (p.flashAttn !== 'auto' && has('--flash-attn')) a.push('--flash-attn', p.flashAttn)
  // KV cache location: on the GPU by default (llama.cpp's default — no flag). When the user
  // pins it to RAM, emit --no-kv-offload so the KV cache lives in system memory, freeing VRAM
  // for a bigger model / longer context at the cost of speed. `kvOffload` is absent on
  // pre-feature saved profiles → `=== false` treats that as the GPU default (no flag).
  if (p.kvOffload === false && has('--no-kv-offload')) a.push('--no-kv-offload')
  // threads 0 = auto → the performance cores on a big.LITTLE CPU, else half the logical cores (autoThreadCount).
  const threads = p.threads > 0 ? p.threads : autoThreadCount({ cores, perfCores: sys?.perfCores })
  if (threads > 0) a.push('--threads', String(threads))
  if (p.threadsBatch > 0) a.push('--threads-batch', String(p.threadsBatch))
  if (p.batchSize && p.batchSize > 0 && has('--batch-size')) a.push('--batch-size', String(p.batchSize))
  if (p.uBatchSize && p.uBatchSize > 0 && has('--ubatch-size')) a.push('--ubatch-size', String(p.uBatchSize))
  if (m.vision && p.useMmproj && m.mmprojPath) a.push('--mmproj', m.mmprojPath)
  if (m.vision && p.useMmproj && !p.mmprojGpu && has('--no-mmproj-offload')) a.push('--no-mmproj-offload')
  if (p.imageMaxTokens > 0 && has('--image-max-tokens')) a.push('--image-max-tokens', String(p.imageMaxTokens))
  if (p.cacheReuse > 0 && has('--cache-reuse')) a.push('--cache-reuse', String(p.cacheReuse))
  // 0 is a real value here (it turns the prompt cache off), so unlike the batch sizes this is not gated on > 0.
  if (isCacheRamMib(p.cacheRam) && has('--cache-ram')) a.push('--cache-ram', String(p.cacheRam))
  if (p.useJinja && has('--jinja')) a.push('--jinja')
  if (p.chatTemplateFile && has('--chat-template-file')) a.push('--chat-template-file', p.chatTemplateFile)
  // Speculative decoding (spec 05 §8). TurboQuant forks expose `--spec-type`:
  //   mtp   → Gemma-4 MTP: a separate gemma4_assistant GGUF via --mtp-head
  //   nextn → Qwen3 NextN: the model's OWN built-in head as the draft
  //   draft → a separate small draft GGUF (`draft-simple` on mainline, `draft` on ik_llama.cpp)
  const specType = has('--spec-type')
  // Whether the engine accepts a given `--spec-type` value (captured by the probe
  // as `spec-type:<value>`). Empty flags = unprobed → allow (graceful degrade).
  const specAccepts = (v: string) => caps.flags.length === 0 || caps.flags.includes(`spec-type:${v}`)
  let specActive = false
  if (p.speculative === 'mtp' && p.mtpHeadPath && has('--mtp-head')) {
    if (specType) a.push('--spec-type', 'mtp')
    a.push('--mtp-head', p.mtpHeadPath)
    specActive = true
  } else if (p.speculative === 'nextn' && specType) {
    // Qwen3 NextN speculative decoding uses the model's own built-in NextN/MTP
    // head as the draft. Mainline llama.cpp names this spec-type `draft-mtp` and
    // takes ONLY --spec-type — no --model-draft. Passing --model-draft pointing
    // at the SAME GGUF (as this used to do unconditionally) makes llama.cpp load
    // a full second copy of the model into RAM: measured +35GB RAM on a 35B MoE
    // model (24GB → 59GB) for a 54% SLOWER generation, with no error printed —
    // a silent, severe regression (GitHub VRAM report). The TurboQuant fork's own
    // `nextn` spec-type value is a different codebase that DOES want --model-draft
    // pointing at the same file (verified when this branch was first written).
    // ik_llama.cpp has no `nextn`/`draft-mtp` value at all — it calls the same
    // self-contained built-in-head mechanism `mtp` (confirmed against its real
    // --help: `--spec-type mtp:n_max=1,p_min=0.0`, no --model-draft in the
    // example, unlike its `dflash` stage which does take one) — same
    // no-model-draft semantics as mainline's draft-mtp, just a different value
    // string. Only `nextn` (the TurboQuant-style value) wants --model-draft.
    const nextnVal = ['nextn', 'draft-mtp', 'mtp'].find((v) => specAccepts(v))
    if (nextnVal === 'draft-mtp' || nextnVal === 'mtp') {
      a.push('--spec-type', nextnVal)
      specActive = true
    } else if (nextnVal === 'nextn' && has('--model-draft')) {
      a.push('--spec-type', nextnVal, '--model-draft', m.path)
      specActive = true
    }
  } else if (p.speculative === 'draft' && p.draftModelPath && has('--model-draft')) {
    // Mainline llama.cpp and the TurboQuant fork renamed `draft` to `draft-simple` and exit at launch
    // on the old value; ik_llama.cpp still calls it `draft`. An engine without --spec-type needs neither.
    const draftVal = specType ? ['draft-simple', 'draft'].find((v) => specAccepts(v)) : undefined
    // With --spec-type probed but no draft value captured, the draft model is dropped rather than launched
    // on a value the engine rejects (same rule as the dflash and nextn branches).
    if (!specType || draftVal) {
      if (draftVal) a.push('--spec-type', draftVal)
      a.push('--model-draft', p.draftModelPath)
      specActive = true
    }
  } else if (p.speculative === 'dflash' && p.draftModelPath && specType) {
    // DFlash: adaptive speculative decoding with a separate draft GGUF (same
    // --spec-draft-model flag as 'draft' mode's --model-draft — llama.cpp aliases
    // them). --spec-dm-controller defaults to 'profit' (the adaptive controller)
    // when omitted, so no extra flag is needed to get the adaptive behavior.
    // Naming varies by fork: mainline/beellama/TurboQuant alias --spec-draft-model to
    // --model-draft and use the enum value `draft-dflash`; ik_llama.cpp only has
    // --model-draft (no --spec-draft-model alias) and its own bare `dflash` value —
    // accept either name/value pair rather than hardcode mainline's.
    const dflashVal = ['draft-dflash', 'dflash'].find((v) => specAccepts(v))
    const draftFlag = has('--spec-draft-model') ? '--spec-draft-model' : has('--model-draft') ? '--model-draft' : null
    if (dflashVal && draftFlag) {
      a.push('--spec-type', dflashVal)
      a.push(draftFlag, p.draftModelPath)
      specActive = true
    }
  }
  // Draft window (GitHub #35): how many tokens the draft head proposes per step before
  // the main model verifies them, and the minimum before verification kicks in. This is
  // a property of the speculation mechanism itself (llama.cpp's shared verify loop), not
  // specific to how the draft is produced — applies to all three modes above, matching
  // e.g. LM Studio's MTP "max/min draft tokens" controls. Absent -> the previous
  // hardcoded 16/1 defaults (unchanged behavior for existing profiles).
  // llama.cpp removed --draft-max/--draft-min (GitHub #43); the successors are
  // --spec-draft-n-max/--spec-draft-n-min. Prefer the old names when the probe
  // confirms them (keeps unprobed/graceful-degrade and older-engine behavior
  // unchanged) and fall back to the new names when it confirms only those.
  if (specActive) {
    if (has('--draft-max')) a.push('--draft-max', String(p.draftMax ?? 16))
    else if (has('--spec-draft-n-max')) a.push('--spec-draft-n-max', String(p.draftMax ?? 16))
    if (has('--draft-min')) a.push('--draft-min', String(p.draftMin ?? 1))
    else if (has('--spec-draft-n-min')) a.push('--spec-draft-n-min', String(p.draftMin ?? 1))
  }
  // Sampling startup defaults — become the engine's per-request defaults; can still
  // be overridden in the chat request body. Only emitted when non-default to avoid
  // cluttering the startup command. llama-server built-in defaults match these values.
  if (p.sampling.temp !== 0.8 && has('--temp')) a.push('--temp', String(p.sampling.temp))
  if (p.sampling.topP !== 0.95 && has('--top-p')) a.push('--top-p', String(p.sampling.topP))
  if (p.sampling.topK !== 40 && has('--top-k')) a.push('--top-k', String(p.sampling.topK))
  if (p.sampling.minP !== 0.05 && has('--min-p')) a.push('--min-p', String(p.sampling.minP))
  if (p.sampling.repeatPenalty !== 1.0 && has('--repeat-penalty')) a.push('--repeat-penalty', String(p.sampling.repeatPenalty))
  if (p.sampling.presencePenalty !== 0.0 && has('--presence-penalty')) a.push('--presence-penalty', String(p.sampling.presencePenalty))
  if (p.sampling.frequencyPenalty !== 0.0 && has('--frequency-penalty')) a.push('--frequency-penalty', String(p.sampling.frequencyPenalty))
  // Context overflow: 'keep' pins the first nKeep tokens during context-shift so the
  // system prompt / initial context is never evicted (--n-keep). 'shift' is the engine
  // default (no flag needed).
  if (p.contextOverflow === 'keep' && p.nKeep > 0 && has('--n-keep')) a.push('--n-keep', String(p.nKeep))
  // Rope scaling: only emitted when the user explicitly requests a non-native scaling
  // type. ropeFreqBase / ropeFreqScale of 0 mean "use the model's native value".
  if (p.ropeScalingType !== 'none' && has('--rope-scaling')) {
    a.push('--rope-scaling', p.ropeScalingType)
    if (p.ropeFreqBase > 0 && has('--rope-freq-base')) a.push('--rope-freq-base', String(p.ropeFreqBase))
    if (p.ropeFreqScale > 0 && has('--rope-freq-scale')) a.push('--rope-freq-scale', String(p.ropeFreqScale))
  }
  // Embedding models activate the /v1/embeddings endpoint via --embeddings.
  if (m.embedding && has('--embeddings')) a.push('--embeddings')
  // Decoder-architecture embedding models (Qwen3-Embedding, gte-Qwen2, ...) rely on
  // last-token pooling; llama.cpp's own GGUF pooling_type auto-detection is tuned for genuine
  // BERT-family archs (mean/cls) and gets these wrong without an explicit override — confirmed
  // live: Qwen3 Embedding 0.6b never answers /v1/embeddings correctly without this. Gated on a
  // curated ALLOW-list (DECODER_EMBED_ARCHS, scanner.ts) rather than "any arch that isn't
  // BERT-family": `embedding` is set by an arch-OR-filename match, so an unparsed GGUF (arch
  // 'unknown') or a BERT variant missing from scanner.ts's own EMBED_ARCHS list are both
  // reachable here too, and a deny-list would force-feed either the wrong pooling silently.
  if (m.embedding && DECODER_EMBED_ARCHS.has(m.arch.toLowerCase()) && has('--pooling')) a.push('--pooling', 'last')
  // Startup GBNF grammar constraint — only emitted when the user has set one.
  if (p.grammar && has('--grammar')) a.push('--grammar', p.grammar)
  // GitHub #222: explicit load mode. The value is whatever the engine's own --help
  // advertised (the UI renders Capabilities.flagInfo's enum list; see LoadProfile.loadMode),
  // so nothing here needs updating when upstream adds or renames a mode. Empty/absent leaves
  // the engine's default, which keeps an untouched profile's launch command unchanged.
  if (p.loadMode && has('--load-mode')) a.push('--load-mode', p.loadMode)
  // Per-layer embeddings (spec 3): same contract as --load-mode above — engine-advertised
  // values, emitted only when the user chose one and the engine has the flag.
  if (p.lazyMode && has('--lazy-mode')) a.push('--lazy-mode', p.lazyMode)
  // --no-mmap has two independent sources: the user's explicit toggle (GitHub #222) and the
  // automatic ROCm + AMD-unified-APU hang workaround (GitHub #85 / ADR-324). ONE emission
  // site, so a load matching both still passes the flag exactly once.
  //
  // The two are deduped against `extraArgs` differently, on purpose. `--no-mmap` typed by
  // hand suppresses both (it's literally the same flag, appended last anyway). `-dio` — the
  // older single-dash spelling of direct I/O — suppresses only the AUTOMATIC path, where it
  // means "the user already applied one of the two interchangeable #85 workarounds"; it must
  // not veto an explicit toggle the user just ticked for an unrelated reason.
  const autoNoMmap = isRocmUnifiedApuLoad(m, sys, binPath) && !p.extraArgs.includes('-dio')
  if ((p.noMmap === true || autoNoMmap) && has('--no-mmap') && !p.extraArgs.includes('--no-mmap')) {
    a.push('--no-mmap')
  }
  a.push(...p.extraArgs)
  return a
}

/** Send Settings' headroom as llama.cpp's fit target only to an engine that probed the flag, and never over the user's
 *  own `--fit-target`/`-fitt` in extra args. */
function fitTargetAllowed(fitTargetMb: number | null, caps: Capabilities, extraArgs: string[]): fitTargetMb is number {
  return fitTargetMb !== null && caps.flags.includes(FIT_TARGET_FLAG) && !extraArgs.some((arg) => arg === '-fitt' || arg === FIT_TARGET_FLAG)
}

/** Map a profile's vLLM block to vLLM OpenAI-server CLI flags (F-027). The manager injects
 *  -m/--model/--served-model-name/--host/--port and the tensor-parallel flag; this returns the
 *  rest. Each flag is emitted only when it deviates from vLLM's own default, so a fresh profile
 *  produces no extra args (launch is unchanged from before this feature). User `extraArgs` pass
 *  through last so they can override anything.
 *
 *  `nativeCtx` is the model's own uncapped `max_position_embeddings` (`ModelEntry.nativeCtx`) —
 *  deliberately NOT `p.ctx`, which `deriveDefault()` caps at 8192 for llama.cpp/MLX's KV-memory
 *  sizing and has no bearing on vLLM once `--max-model-len` is left unset (see below).
 *
 *  `jev` (ADR-434 (g)): a Jev model's verified classifier flags go between the profile's flags and
 *  the user's extra args, minus any flag the user already set, so the user wins without duplicates.
 *  A Jev model that has chosen no length of its own also gets a capped `--max-model-len`
 *  ({@link jevMaxModelLen}) rather than vLLM's own derivation, which crashes its profile run. */
export function vllmProfileToArgs(p: LoadProfile, nativeCtx: number, jev?: JevInfo): string[] {
  const v = p.vllm ?? defaultVllm()
  const a: string[] = []
  const jevDefaultLen = jev ? jevMaxModelLen(nativeCtx, p.extraArgs) : 0
  const maxModelLen = v.maxModelLen > 0 ? v.maxModelLen : jevDefaultLen
  if (maxModelLen > 0) a.push('--max-model-len', String(maxModelLen))
  // vLLM's own --max-num-batched-tokens defaults to 2048, and its scheduler config
  // validator hard-rejects (refuses to start) any effective max-model-len larger than
  // that — not a soft truncation. When --max-model-len is left unset, vLLM derives its
  // own from the model's real max_position_embeddings, so --max-num-batched-tokens must
  // be raised to match THAT (nativeCtx), not the 8192-capped p.ctx used elsewhere.
  const effectiveMaxLen = maxModelLen > 0 ? maxModelLen : nativeCtx || 8192
  if (effectiveMaxLen > 2048) a.push('--max-num-batched-tokens', String(effectiveMaxLen))
  if (v.gpuMemoryUtilization > 0 && v.gpuMemoryUtilization !== 0.9) {
    a.push('--gpu-memory-utilization', String(v.gpuMemoryUtilization))
  }
  if (v.maxNumSeqs > 0) a.push('--max-num-seqs', String(v.maxNumSeqs))
  if (v.dtype !== 'auto') a.push('--dtype', v.dtype)
  if (v.kvCacheDtype !== 'auto') a.push('--kv-cache-dtype', v.kvCacheDtype)
  if (v.enforceEager) a.push('--enforce-eager')
  if (v.trustRemoteCode) a.push('--trust-remote-code')
  if (jev) a.push(...jevLaunchArgs(jev, p.extraArgs))
  a.push(...p.extraArgs)
  return a
}
