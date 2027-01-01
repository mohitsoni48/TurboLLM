// The usage figures stored with a chat reply (CHEF-C-099, CHEF-C-116): built from the figures the turn keeps (the last
// round's, or the extra pass's when that round reported neither usage nor timings) and the turn's clock. Pure apart from
// readPassFigures, which fills the record it is given: the tool loop collects the inputs, this decides what is stored.
import { litertLmPrefillStats } from '../engines/litert-lm'
import type { MessageStats } from './db'

/** The usage block an engine streams at the end of a request. */
export interface EngineUsage {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
}

/** What the kept round reported, and the fallbacks the turn holds for it. */
export interface KeptRoundFigures {
  usage: EngineUsage
  /** llama.cpp's `timings` (prompt_n, predicted_n, the speeds and durations); empty when the engine sent none. */
  timings: Record<string, number>
  /** GitHub #52 item 9: the prompt size and the cached part from the last `prompt_progress` chunk, the only prompt
   *  figures that exist before a round's usage arrives. 0 when the engine sent none. */
  promptTotal: number
  promptCached: number
  /** The streamed content pieces of the kept figures: the fallback for a missing completion count. */
  outputPieces: number
}

/** The turn as a whole: its clock, its model and how it ended. */
export interface TurnFacts {
  totalMs: number
  ttftMs: number
  thinkMs: number
  ctxMax: number
  model: string
  aborted: boolean
  engineFailed: boolean
  /** Whether speeds may be derived from the turn's clock when the round sent no timings: not once an extra pass ran,
   *  whose time the clock then includes (vector tf-004). */
  speedFromTurnClock: boolean
  /** LiteRT-LM on this machine, one round and no tool calls: its prefill is derived from the time to first token. */
  prefillFromTtft: boolean
}

/** The last round's figures as the turn holds them, and whether that round's own stream reported usage or timings
 *  (the turn's figures can still hold an earlier tool round's, vector tf-009). */
export interface LastRoundFigures extends KeptRoundFigures {
  reported: boolean
}

/** The figures a reply keeps (vector chef_turn_figures, `kept_request`): the last round's, unless it reported neither
 *  usage nor timings and an extra pass ran, whose own figures then stand (CHEF-C-099.7). */
export function keptFigures(lastRound: LastRoundFigures, extraPass?: KeptRoundFigures): KeptRoundFigures {
  return extraPass && !lastRound.reported ? extraPass : lastRound
}

/** Reads one streamed chunk's usage, timings and prompt progress into the extra pass's own figures. */
export function readPassFigures(figures: KeptRoundFigures, chunk: Record<string, unknown>): void {
  if (chunk.usage) figures.usage = chunk.usage as EngineUsage
  if (chunk.timings) figures.timings = chunk.timings as Record<string, number>
  const progress = chunk.prompt_progress as { total?: number; cache?: number } | undefined
  if (progress?.total) {
    figures.promptTotal = progress.total
    figures.promptCached = progress.cache ?? 0
  }
}

export function replyStats(kept: KeptRoundFigures, turn: TurnFacts): Partial<MessageStats> {
  // An aborted turn can be cut off before the final usage arrives, so the streamed pieces stand in for the completion
  // count and the streamed prompt total for the prompt count (GitHub #52): measured values, never invented ones.
  const genTokensFallback = kept.usage.completion_tokens || kept.outputPieces
  const promptTokensFallback = kept.usage.prompt_tokens || kept.promptTotal
  const stats: Partial<MessageStats> = {
    ttftMs: turn.ttftMs,
    totalMs: turn.totalMs,
    thinkMs: turn.thinkMs,
    // Cache-reused prompt tokens still sit in the context window, so they count. A turn that failed before the engine
    // reported its prompt's size has no measurement: no ctxUsed, so the compaction gate reads the last reply that has one.
    ...(turn.engineFailed && !promptTokensFallback ? {} : { ctxUsed: promptTokensFallback + genTokensFallback }),
    ctxMax: turn.ctxMax,
    model: turn.model,
    aborted: turn.aborted,
  }
  const fullPrompt = kept.usage.prompt_tokens ?? 0
  const cachedExplicit = kept.usage.prompt_tokens_details?.cached_tokens
  const timings = kept.timings
  if (timings.prompt_n) {
    const processed = timings.prompt_n
    stats.promptTokens = fullPrompt || processed
    stats.promptMs = timings.prompt_ms
    stats.promptTps = timings.prompt_per_second
    stats.genTokens = timings.predicted_n
    stats.genMs = timings.predicted_ms
    stats.tps = timings.predicted_per_second
    stats.cachedTokens = cachedExplicit ?? Math.max(0, (fullPrompt || processed) - processed)
    return stats
  }
  stats.promptTokens = promptTokensFallback
  stats.genTokens = genTokensFallback
  stats.cachedTokens = cachedExplicit ?? kept.promptCached
  if (!turn.speedFromTurnClock) return stats
  stats.genMs = turn.totalMs - turn.ttftMs
  stats.tps = stats.genMs > 0 ? Math.round((stats.genTokens / stats.genMs) * 1000 * 10) / 10 : 0
  if (turn.prefillFromTtft) {
    const prefill = litertLmPrefillStats(kept.usage.prompt_tokens, turn.ttftMs)
    if (prefill) {
      stats.promptMs = prefill.promptMs
      stats.promptTps = prefill.promptTps
    }
  }
  return stats
}
