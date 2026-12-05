// The reasoning-effort levels a model's chat template accepts, read from the template text itself.

export interface ReasoningLevels {
  efforts: string[]
  defaultEffort: string | null
}

/** Qwen3.8's set: the template of the first model with a reasoning_effort control. */
const QWEN38_LEVELS: ReasoningLevels = { efforts: ['xhigh', 'medium', 'low'], defaultEffort: 'xhigh' }

// `reasoning_effort not in ('a', 'b')`; Qwen3.8 names the variable `resolved_reasoning_effort`,
// which the unanchored match covers.
const LEVEL_TUPLE = /reasoning_effort\s+not\s+in\s*\(([^)]*)\)/
// `reasoning_effort|default('x')` or `reasoning_effort if ... else 'x'`.
const DEFAULT_FILTER = /reasoning_effort\s*\|\s*default\(\s*(?:'([^']+)'|"([^"]+)")/
const DEFAULT_CONDITIONAL = /reasoning_effort\s+if\s+[^'"\n]*?\belse\s+(?:'([^']+)'|"([^"]+)")/

function quotedStrings(tuple: string): string[] {
  return [...tuple.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2] ?? '')
}

/** Undefined when the template never mentions `reasoning_effort`; the Qwen3.8 set when it does but
 *  no level list can be read from it. */
export function extractReasoningLevels(template: string): ReasoningLevels | undefined {
  if (!template.includes('reasoning_effort')) return undefined
  const tuple = LEVEL_TUPLE.exec(template)
  const efforts = tuple ? quotedStrings(tuple[1]!) : []
  if (efforts.length === 0) return { ...QWEN38_LEVELS, efforts: [...QWEN38_LEVELS.efforts] }
  const match = DEFAULT_FILTER.exec(template) ?? DEFAULT_CONDITIONAL.exec(template)
  const defaultEffort = match?.[1] ?? match?.[2] ?? null
  return { efforts, defaultEffort }
}

/** The one place a ModelEntry's level fields become a ReasoningLevels. */
export function reasoningLevelsOf(entry: { reasoningEfforts?: string[]; reasoningEffortDefault?: string | null }): ReasoningLevels | undefined {
  if (!entry.reasoningEfforts?.length) return undefined
  return { efforts: entry.reasoningEfforts, defaultEffort: entry.reasoningEffortDefault ?? null }
}
