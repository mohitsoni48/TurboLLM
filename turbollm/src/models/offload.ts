// The one place that decides whether a llama-server load uses llama.cpp's own fit or pinned
// offload numbers (ADR-190, ADR-325, ADR-337). The argv builder, the automatic profile, keep-N
// placement, auto-tune and telemetry all ask this module so they never disagree.
//
// Type-only imports from ./profile and ../sysinfo/sysinfo: profile.ts imports this module.
import type { Capabilities } from '../config/config'
import { VRAM_HEADROOM_SPILL_MB } from '../config/vram-headroom'
import type { LoadProfile } from './profile'
import type { ModelEntry } from './scanner'
import type { SysInfo } from '../sysinfo/sysinfo'

/** `fit`: omit `-ngl` (and `--n-cpu-moe` for MoE) so llama.cpp places the model.
 *  `pinned`: emit the numbers; `null` means that flag is not emitted at all. */
export type OffloadPlan =
  | { kind: 'fit'; fitTargetMb: number | null }
  | { kind: 'pinned'; ngl: number | null; nCpuMoe: number | null }

export type FitBlocker = 'engine' | 'not-requested' | 'tensor-split' | 'split-mode' | 'extra-args'

type EngineFlags = Pick<Capabilities, 'flags'>
type FitKey = 'nglFit' | 'nCpuMoeFit'

export const FIT_FLAG = '--fit'
export const FIT_TARGET_FLAG = '--fit-target'

/** Any of these in a user's extra args makes llama.cpp's fit abort or fight the user's own
 *  placement, so the load stays pinned. Whole argv elements only. */
export const OFFLOAD_ARG_TOKENS: ReadonlySet<string> = new Set([
  '-ngl', '--gpu-layers', '--n-gpu-layers',
  '-ot', '--override-tensor',
  '-cmoe', '--cpu-moe', '-ncmoe', '--n-cpu-moe',
  '-ts', '--tensor-split',
  '-sm', '--split-mode',
  '-fit', FIT_FLAG,
])

export function planOffload(
  p: LoadProfile, m: ModelEntry, caps: EngineFlags,
  ctx: { gpuDetected: boolean; headroomMb?: number },
): OffloadPlan {
  if (fitBlocker(p, m, caps) === null) return { kind: 'fit', fitTargetMb: fitTargetMb(ctx.headroomMb) }
  return pinnedPlan(p, m, ctx.gpuDetected)
}

/** Today's pinned rules (ADR-337): `-ngl 0` is explicit only on a GPU box, and MoE emits
 *  `--n-cpu-moe` exactly when `-ngl` is explicit. */
function pinnedPlan(p: LoadProfile, m: ModelEntry, gpuDetected: boolean): OffloadPlan {
  const nglExplicit = p.ngl > 0 || (p.ngl === 0 && gpuDetected)
  return {
    kind: 'pinned',
    ngl: nglExplicit ? p.ngl : null,
    nCpuMoe: m.moe && nglExplicit ? p.nCpuMoe : null,
  }
}

/** Why this load cannot use llama.cpp's fit, or `null` when it can. Deliberately no host check:
 *  an explicit Auto-fit works on every host whose engine probed `--fit`. */
export function fitBlocker(p: LoadProfile, m: ModelEntry, caps: EngineFlags): FitBlocker | null {
  if (!requestsFit(p, m)) return 'not-requested'
  if (!engineSupportsFit(caps)) return 'engine'
  if (p.gpu?.splitMode === 'row') return 'split-mode'
  if (hasPinnedTensorSplit(p)) return 'tensor-split'
  if ((p.extraArgs ?? []).some((arg) => OFFLOAD_ARG_TOKENS.has(arg))) return 'extra-args'
  return null
}

function hasPinnedTensorSplit(p: LoadProfile): boolean {
  return (p.gpu?.tensorSplit.length ?? 0) > 0 && p.gpu.splitMode !== 'none'
}

/** Strict: an unprobed engine (`flags: []`) is not a `--fit` engine (closes ADR-190 Finding C).
 *  `--fit-target` marks llama.cpp's own fit, which runs whenever `-ngl` is absent. ik_llama.cpp has
 *  `--fit` without it: a switch that is off unless passed, so omitting `-ngl` there puts every
 *  layer on the GPU. */
export function engineSupportsFit(caps: EngineFlags): boolean {
  return caps.flags.includes(FIT_FLAG) && caps.flags.includes(FIT_TARGET_FLAG)
}

/** For MoE only `nCpuMoeFit` counts; a dense `nglFit` is ignored there (ADR-325 Finding D). */
export function requestsFit(p: Pick<LoadProfile, FitKey>, m: Pick<ModelEntry, 'moe'>): boolean {
  return p[fitKeyFor(m)] === true
}

function fitKeyFor(m: Pick<ModelEntry, 'moe'>): FitKey {
  return m.moe ? 'nCpuMoeFit' : 'nglFit'
}

/** `--fit-target` is Settings' VRAM headroom alone (ADR-155). llama-server already adds the
 *  mmproj's memory to its own target, so the vision encoder is not added here. */
export function fitTargetMb(headroomMb: number | undefined): number | null {
  if (headroomMb === undefined || headroomMb === VRAM_HEADROOM_SPILL_MB) return null
  return Math.round(headroomMb)
}

/** The fit flags as they took effect on the command line, for telemetry and auto-tune results. */
export function effectiveOffload(p: LoadProfile, m: ModelEntry, caps: EngineFlags): { nglFit: boolean; nCpuMoeFit: boolean } {
  if (fitBlocker(p, m, caps) === null) return { nglFit: true, nCpuMoeFit: m.moe }
  return { nglFit: false, nCpuMoeFit: false }
}

/** A layer that sets an offload number reads as pinned. `raw` is the stored layer a read view
 *  came from. An explicit `true` is kept. */
export function pinWhereOffloadNumbersSet<T extends Partial<LoadProfile>>(layer: T, raw: Partial<LoadProfile> = layer): T {
  if (raw.ngl === undefined && raw.nCpuMoe === undefined) return layer
  return { ...layer, nglFit: layer.nglFit ?? false, nCpuMoeFit: layer.nCpuMoeFit ?? false }
}

export function withAutoFitOff(p: LoadProfile): LoadProfile {
  return { ...p, nglFit: false, nCpuMoeFit: false }
}

/** The whole model on the GPU: what the fit-mode VRAM estimate shows. */
export function fullGpuProfile(p: LoadProfile, m: Pick<ModelEntry, 'blockCount'>): LoadProfile {
  return { ...p, ngl: m.blockCount > 0 ? m.blockCount + 1 : 99, nCpuMoe: 0 }
}

/** Windows or Linux whose discrete GPUs are all NVIDIA or AMD (at least one). Integrated
 *  (`unified`) GPUs beside such a card are ignored; unified-memory-only hosts, Android, macOS and
 *  discrete Intel/unknown cards keep the pinned default (ADR-304/306/380). Gates only the default
 *  and auto-tune's automatic fit candidate, never an explicit Auto-fit. */
export function fitByDefaultHost(sys: Pick<SysInfo, 'os' | 'gpus'>): boolean {
  const platform = sys.os.split('/')[0]
  if (platform !== 'win32' && platform !== 'linux') return false
  const discrete = sys.gpus.filter((g) => g.unified !== true && !isRyzenVegaGpu(g.name))
  return discrete.length > 0 && discrete.every((g) => g.vendor === 'nvidia' || g.vendor === 'amd')
}

/** Ryzen integrated GPUs that sysinfo can report as separate cards. Separate Vega cards ("RX Vega 56",
 *  chip name "Vega 10 XL/XT") match none of these. */
const WINDOWS_RYZEN_VEGA = /\bvega\s*\d+\s+(mobile\s+)?graphics\b/i
const LINUX_RYZEN_VEGA = /\bradeon vega (series|mobile)\b|\b(raven|picasso|renoir|lucienne|cezanne|barcelo)\b/i

function isRyzenVegaGpu(name: string): boolean {
  return WINDOWS_RYZEN_VEGA.test(name) || LINUX_RYZEN_VEGA.test(name)
}

/** The Auto-fit choice the user actually wrote for this model kind, read from raw stored or
 *  requested layers (later layers win), or `undefined` when none holds a boolean. An inferred
 *  pin is never a choice. */
export function explicitFit(m: Pick<ModelEntry, 'moe'>, ...rawLayers: (Partial<LoadProfile> | undefined)[]): boolean | undefined {
  const key = fitKeyFor(m)
  return rawLayers.map((layer) => layer?.[key]).reverse().find((v): v is boolean => typeof v === 'boolean')
}
