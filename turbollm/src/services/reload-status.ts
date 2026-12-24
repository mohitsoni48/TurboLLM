// The pending and failed reload of the model ComfyUI unloaded, as the local status read carries them (MGEN-C-116,
// MGEN-C-036.7 to .9): the engine state reads reload pending while a reload waits, or starting while it loads; the
// reported failure goes only to a caller that may load models (SF-7). Local-only, like `launchCommand`: the Turbo Link
// façade's shared builder (status-view.ts) is unchanged.
import type { Context } from 'hono'
import type { EngineRuntime, EngineState, ReloadFailureView } from '../contract/status'
import type { Deps } from '../deps'
import type { ReloadFailureRecord } from '../engines/comfy-guard'
import { apiCredential } from '../media/http/credential'

/** Whether the caller of `c` hears reload failures: the owner, or a credential holding `models:load` (SF-7). */
export function hearsReloadFailures(c: Context, d: Deps): boolean {
  const credential = apiCredential(c, d)
  return credential.grant === null || credential.grant.includes('models:load')
}

/** The failure as the status and the event carry it: the model, its key and the reason, never a path. */
export function reloadFailureView(failure: ReloadFailureRecord): ReloadFailureView {
  return { modelKey: failure.modelKey, modelName: failure.modelName, reason: failure.reason }
}

/** `engine` with the reload's state and fields for the caller of `c`. */
export function withReload(c: Context, d: Deps, engine: EngineRuntime): EngineRuntime {
  const guard = d.comfy
  if (!guard) return engine
  const shown: EngineRuntime = { ...engine, state: guard.shownEngineState(engine.state) as EngineState }
  const pending = guard.pendingReload()
  if (pending) shown.pendingReload = { modelKey: pending.modelKey, modelName: pending.modelName }
  const failure = guard.reloadFailure()
  if (failure && hearsReloadFailures(c, d)) shown.reloadFailure = reloadFailureView(failure)
  return shown
}
