import { getStatus, loadModel } from '../../lib/api'
import type { Status } from '../../lib/types'
import type { StartedTune } from './steps/define'

/** Loads the user's model again after an auto-tune took the engine, which stops the sweep if one is running. Resolves
 *  once the daemon took the load, or when there is nothing to give back; rejects when it refused. */
export async function reloadTunedModel(tune: StartedTune): Promise<void> {
  await reloadIf(tune, (status) => !engineTakenSince(tune, status))
}

/** The same, but a running sweep goes on. */
export async function reloadTunedModelUnlessSweeping(tune: StartedTune): Promise<void> {
  await reloadIf(tune, (status) => !status.bench.running && !engineTakenSince(tune, status))
}

/** Decided on a fresh status, not the last poll: a model the user loaded since must never be replaced. */
async function reloadIf(tune: StartedTune, wanted: (status: Status) => boolean): Promise<void> {
  if (wanted(await getStatus())) await loadModel(tune.modelKey)
}

/** Whether something was loaded, or is about to be, after the tune was started. */
function engineTakenSince(tune: StartedTune, status: Status): boolean {
  // The daemon records a load when it is asked for, so this also catches one still waiting for the old model to stop,
  // while no model is named, and one that failed.
  const lastAskedFor = status.lastLoaded?.modelKey
  if (lastAskedFor && lastAskedFor !== tune.modelKey) return true
  // The tuned model on the engine is a sweep candidate, or the original on its way out.
  const tuneHasEngine = tune.stopping || status.bench.running
  if (tuneHasEngine) return status.model !== null && status.model.key !== tune.modelKey
  return status.engine.state !== 'stopped' && status.engine.state !== 'error'
}
