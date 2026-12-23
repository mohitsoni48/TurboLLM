import { getStatus, loadModel } from '../../lib/api'
import type { Status } from '../../lib/types'
import type { StartedTune } from './steps/define'

let reloadUnderWay: Promise<void> | undefined

/** Loads the user's model again after an auto-tune took the engine, which stops the sweep if one is running. Resolves
 *  once the daemon took the load, or when there is nothing to give back; rejects when it refused. The daemon answers
 *  only once the sweep is torn down, up to 15 s; whoever leaves by another way meanwhile joins that load, since a second
 *  one would stop the model the first just brought up. */
export function reloadTunedModel(tune: StartedTune): Promise<void> {
  reloadUnderWay ??= loadUnlessEngineTaken(tune).finally(() => { reloadUnderWay = undefined })
  return reloadUnderWay
}

/** Decided on a fresh status, not the last poll: a model the user loaded since must never be replaced. */
async function loadUnlessEngineTaken(tune: StartedTune): Promise<void> {
  if (!engineTakenSince(tune, await getStatus())) await loadModel(tune.modelKey)
}

/** Whether something was loaded, or is about to be, after the tune was started. */
function engineTakenSince(tune: StartedTune, status: Status): boolean {
  // The daemon records a load when it is asked for, so this also catches one still waiting for the old model to stop,
  // while no model is named, and one that failed.
  const lastAskedFor = status.lastLoaded?.modelKey
  if (lastAskedFor && lastAskedFor !== tune.modelKey) return true
  const { running: sweeping, modelKey: sweptKey } = status.bench
  if (sweeping && sweptKey && sweptKey !== tune.modelKey) return true
  // The tuned model on the engine is a sweep candidate, or the original on its way out.
  const tuneHasEngine = tune.stopping || sweeping
  if (tuneHasEngine) return status.model !== null && status.model.key !== tune.modelKey
  return status.engine.state !== 'stopped' && status.engine.state !== 'error'
}
