// What a turn's upstream decides about the request the turn builds: whether this machine's engine reads past
// reasoning as a field, and whether it reads images at all. A linked host's engine is not this machine's to judge.
import type { Deps } from '../deps'
import { engineTakesReasoningAsField, engineWithholdsVision } from '../engines/compat'
import { servingEngineKind } from '../engines/serving'
import type { ChatUpstream } from './chat-upstream'

/** Whether this turn's past reasoning goes to the engine as each message's `reasoning_content` rather than folded into
 *  its text (buildEngineMessages): this machine's LiteRT-LM engine or in-app SDK engine, whose bundle templates decide
 *  what of it the model sees. A linked host's engine keeps the fold. */
export function reasoningAsField(d: Pick<Deps, 'registry' | 'manager'>, upstream: ChatUpstream): boolean {
  return !upstream.remote && engineTakesReasoningAsField(servingEngineKind(d))
}

/** Whether this turn's images must not reach the engine: this machine's engine reads none (the in-app SDK engine,
 *  G-2). A linked host's engine is its own (ADR-376), so a remote turn keeps its images. */
export function localEngineWithholdsVision(d: Pick<Deps, 'registry' | 'manager'>, upstream: ChatUpstream): boolean {
  return !upstream.remote && engineWithholdsVision(servingEngineKind(d))
}
