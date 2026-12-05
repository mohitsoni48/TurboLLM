import type { Deps } from '../deps'
import type { RemoteTarget } from '../link/link-proxy'
import { reasoningLevelsOf, type ReasoningLevels } from '../models/reasoning-levels'

// A chat template's reasoning-depth control. The levels differ per model (Qwen3.8: low/medium/xhigh;
// Qwen4: low/high/xhigh, read from the model's own template into ReasoningLevels) and are sent as
// `chat_template_kwargs.reasoning_effort`; a template `raise_exception`s on a level it does not
// list, so every caller on the way from client JSON to the engine request must go through this
// parser and then `fitReasoningEffort`, which maps the value onto the model's own levels, rather
// than forwarding a client-supplied string directly. 'off' is NOT a template value —
// it's this control's way of disabling thinking entirely, same as the old thinking-budget
// slider's 0 position. Callers must translate 'off' into `enable_thinking: false` (and,
// for parity with that slider, `thinking_budget_tokens: 0`) instead of ever putting the
// literal string "off" in `reasoning_effort` — the template's `enable_thinking` branch
// wraps the whole `reasoning_effort` read, so once thinking is off the field is never even
// consulted, but it must still never be sent as "off".
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh'

const VALID = new Set<string>(['off', 'low', 'medium', 'high', 'xhigh'])

// The OpenAI-standard `reasoning_effort` enum is what generic OpenAI-compatible clients —
// opencode, LiteLLM, plain SDK scripts — send natively, and none of its values except
// 'low'/'medium' are ones Qwen3.8's template accepts: it only ever recognizes
// 'low'/'medium'/'xhigh' and `raise_exception`s on anything else. Every OpenAI value is
// therefore aliased here, in the one shared parser, so each caller gets them for free rather
// than reimplementing the mapping:
//
//   'high' is canonical, not an alias: whether it means 'high' or 'xhigh' depends on the target
//   model's levels, so fitReasoningEffort maps it per model (GitHub #213 was the 500 from sending
//   a raw 'high' to Qwen3.8).
//   'none'    → 'off'    GitHub #213 follow-up, reported against v1.12.6 (which already had
//                        the earlier alias set). OpenAI added 'none' for "don't reason at all",
//                        and opencode sends it for its no-reasoning variant. Unmapped, it
//                        parsed to undefined — and since gateway.ts ALWAYS deletes the raw
//                        top-level key, the parameter vanished entirely instead of turning
//                        thinking off. The reporter saw the field reach LM Studio (which
//                        forwards it verbatim) but never TurboLLM's engine. 'off' is this
//                        control's own no-thinking value, so 'none' means exactly it.
//   'minimal' → 'low'    OpenAI's lowest non-zero tier, which has no distinct Qwen3.8
//                        equivalent; the nearest real level beats silently dropping it.
//
// A `Map`, not a plain object: a plain-object lookup (`ALIASES[value]`) resolves inherited
// `Object.prototype` members for a key like 'constructor' or '__proto__', handing back a
// function or `Object.prototype` itself instead of `undefined` — which this parser's callers
// then write straight into `chat_template_kwargs.reasoning_effort`, the exact `raise_exception`
// this function exists to prevent. A `Map` has no prototype-chain lookup, so no key can do that.
const ALIASES = new Map<string, ReasoningEffort>([
  ['none', 'off'],
  ['minimal', 'low'],
])

/** Undefined for anything not exactly one of the five supported values or an alias
 *  (including absent/undefined/empty-string input) — callers omit the field entirely rather
 *  than risk sending a value the template rejects. */
export function parseReasoningEffort(value: unknown): ReasoningEffort | undefined {
  if (typeof value !== 'string') return undefined
  if (VALID.has(value)) return value as ReasoningEffort
  return ALIASES.get(value)
}

/** The levels that rank on the low-to-xhigh scale; 'off' is a level of a template, never a depth. */
const DEPTH_ORDER: readonly string[] = ['low', 'medium', 'high', 'xhigh']

function nearestAccepted(effort: ReasoningEffort, accepted: string[]): string {
  const rankOf = (level: string): number => DEPTH_ORDER.indexOf(level)
  const wanted = rankOf(effort)
  return accepted.reduce((best, level) => {
    const gap = Math.abs(rankOf(level) - wanted)
    const bestGap = Math.abs(rankOf(best) - wanted)
    // Ties go to the deeper level.
    return gap < bestGap || (gap === bestGap && rankOf(level) > rankOf(best)) ? level : best
  })
}

/** What to put in `chat_template_kwargs.reasoning_effort` for `effort` on a model that accepts `levels`:
 *  the nearest accepted level, or undefined when that is the model's own default (the template applies it
 *  without being told) or the model accepts no depth at all. 'off' always means thinking off. With no levels
 *  parsed for the model, today's behaviour: the effort as asked, except 'high', which only Qwen3.8's
 *  'xhigh' ever answered to. A default that is not among the accepted levels is no default. */
export function fitReasoningEffort(effort: ReasoningEffort, levels: ReasoningLevels | undefined): ReasoningEffort | undefined {
  if (effort === 'off') return 'off'
  if (!levels) return effort === 'high' ? 'xhigh' : effort
  const accepted = levels.efforts.filter((level) => DEPTH_ORDER.includes(level))
  if (accepted.length === 0) return undefined
  const fitted = accepted.includes(effort) ? effort : nearestAccepted(effort, accepted)
  const modelDefault = levels.defaultEffort !== null && accepted.includes(levels.defaultEffort) ? levels.defaultEffort : null
  return fitted === modelDefault ? undefined : (fitted as ReasoningEffort)
}

/** The levels of the model a turn runs on. A linked host's model: what the host advertised (undefined when it
 *  advertised none, or the link is down: fitReasoningEffort then keeps the legacy mapping, 'high' to 'xhigh').
 *  A local one: its scanner entry, by a pool slot's `libraryKey`, else the primary's loaded model. */
export function reasoningLevelsFor(d: Pick<Deps, 'scanner' | 'manager' | 'remoteCatalog'>, target: { remote?: RemoteTarget; libraryKey?: string }): ReasoningLevels | undefined {
  if (target.remote) {
    const advertised = d.remoteCatalog?.modelOn(target.remote.linkId, target.remote.modelKey)
    return advertised ? reasoningLevelsOf(advertised) : undefined
  }
  const key = target.libraryKey ?? d.manager.status?.().model?.key
  const entry = key ? d.scanner?.get?.(key) : undefined
  return entry ? reasoningLevelsOf(entry) : undefined
}
