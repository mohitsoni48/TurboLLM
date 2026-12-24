// The reload failure capture of gpu-guard-split checks.md (Harness): every reload failure the split guard reports for
// MGEN-C-116, in order, read from the guard's own surface (seam plan 11.3 C: `onReloadFailure(listener)`, whose
// listener is given the failure record). A guard without that surface reports nothing, so a check that expects a
// reported failure fails on it for the reason the check names.
import type { ComfyGuard } from '../../comfy-guard'
import type { StartOpts } from '../../manager'

/** One reported failed reload: the model, the load options it was to load with, and the reason shown. */
export interface ReloadFailureRecord {
  modelKey: string
  modelName: string
  options: StartOpts
  reason: string
}

interface ReloadFailureSource {
  onReloadFailure(listener: (failure: ReloadFailureRecord) => void): () => void
}

/** Calls `onFailure` with each reload failure `guard` reports from now on. */
export function captureReloadFailures(guard: ComfyGuard, onFailure: (failure: ReloadFailureRecord) => void): void {
  // The surface is new with GPGS-C-010; the guard on the branch before it is built has none.
  const source = guard as ComfyGuard & Partial<ReloadFailureSource>
  source.onReloadFailure?.((failure) => onFailure(failure))
}

/** The load options as the vectors write them (`ctx 8192`): the extra arguments the model was started with. */
export function optionsInVectorWords(options: StartOpts): string {
  return options.extraArgs.join(' ')
}
