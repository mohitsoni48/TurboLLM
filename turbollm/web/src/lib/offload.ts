// Mirror of the daemon's offload decision (src/models/offload.ts), so the model dialog decides fit vs pinned exactly
// as a load will. The web bundle cannot import daemon code; offload.test.ts checks this against a verbatim copy
// of the daemon's case table, kept identical by src/models/offload.test.ts. Only what the dialog needs is mirrored: it never builds argv, so the pinned numbers (planOffload) and the
// fit-by-default host rule stay daemon-only. The pin a set number implies is mirrored (pinWhereOffloadNumbersSet): a preset or a
// moved slider changes the draft without a round trip through the daemon's resolveProfile.
import type { LoadProfile, ModelEntry, UserSetProfile } from './types'

export type FitBlocker = 'engine' | 'not-requested' | 'tensor-split' | 'split-mode' | 'extra-args'

type FitKey = 'nglFit' | 'nCpuMoeFit'

const FIT_FLAG = '--fit'
const FIT_TARGET_FLAG = '--fit-target'

/** Any of these in a user's extra args makes llama.cpp's fit abort or fight the user's own placement. Whole argv
 *  elements only. */
export const OFFLOAD_ARG_TOKENS: ReadonlySet<string> = new Set([
  '-ngl', '--gpu-layers', '--n-gpu-layers',
  '-ot', '--override-tensor',
  '-cmoe', '--cpu-moe', '-ncmoe', '--n-cpu-moe',
  '-ts', '--tensor-split',
  '-sm', '--split-mode',
  '-fit', FIT_FLAG,
])

/** Why this load cannot use llama.cpp's fit, or `null` when it can (the daemon's order, first match wins). */
export function fitBlocker(p: LoadProfile, m: Pick<ModelEntry, 'moe'>, flags: string[]): FitBlocker | null {
  if (!requestsFit(p, m)) return 'not-requested'
  if (!engineSupportsFit(flags)) return 'engine'
  if (p.gpu?.splitMode === 'row') return 'split-mode'
  if (hasPinnedTensorSplit(p)) return 'tensor-split'
  if ((p.extraArgs ?? []).some((arg) => OFFLOAD_ARG_TOKENS.has(arg))) return 'extra-args'
  return null
}

function hasPinnedTensorSplit(p: LoadProfile): boolean {
  return (p.gpu?.tensorSplit.length ?? 0) > 0 && p.gpu.splitMode !== 'none'
}

/** Strict: an engine that did not probe both flags (an unprobed one, or ik_llama.cpp, whose `--fit` is off unless passed)
 *  is not a fit engine. */
export function engineSupportsFit(flags: string[]): boolean {
  return flags.includes(FIT_FLAG) && flags.includes(FIT_TARGET_FLAG)
}

/** For MoE only `nCpuMoeFit` counts; a dense `nglFit` is ignored there. */
export function requestsFit(p: Pick<LoadProfile, FitKey>, m: Pick<ModelEntry, 'moe'>): boolean {
  return p[m.moe ? 'nCpuMoeFit' : 'nglFit'] === true
}

/** `shown` with the Auto-fit flags it will load with: a set `ngl` or `nCpuMoe` pins the offload unless the user turned
 *  Auto-fit on (the daemon's function of the same name). For display only: the inferred `false` is never sent or saved. */
export function pinWhereOffloadNumbersSet(shown: LoadProfile, userSet: UserSetProfile): LoadProfile {
  if (userSet.ngl === undefined && userSet.nCpuMoe === undefined) return shown
  return { ...shown, nglFit: userSet.nglFit ?? false, nCpuMoeFit: userSet.nCpuMoeFit ?? false }
}

/** The whole model on the GPU: what the fit-mode VRAM estimate shows. */
export function fullGpuProfile(p: LoadProfile, m: Pick<ModelEntry, 'blockCount'>): LoadProfile {
  return { ...p, ngl: m.blockCount > 0 ? m.blockCount + 1 : 99, nCpuMoe: 0 }
}
