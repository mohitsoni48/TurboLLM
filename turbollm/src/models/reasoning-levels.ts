// The reasoning-effort levels a model's chat template accepts, read from the template text itself.

export interface ReasoningLevels {
  efforts: string[]
  defaultEffort: string | null
}

// Templates come from any downloaded model, so the patterns are bounded and a template past this size is
// not searched: extraction runs on every scan and must not stall the event loop on a crafted one.
const MAX_TEMPLATE_CHARS = 256 * 1024

// `reasoning_effort not in ('a', 'b')`; Qwen3.8 names the variable `resolved_reasoning_effort`,
// which the unanchored match covers.
const LEVEL_TUPLE = /reasoning_effort\s+not\s+in\s*\(([^)]{0,512})\)/
// `reasoning_effort|default('x')` or `reasoning_effort if ... else 'x'`.
const DEFAULT_FILTER = /reasoning_effort\s*\|\s*default\(\s*(?:'([^']+)'|"([^"]+)")/
const DEFAULT_CONDITIONAL = /reasoning_effort\s+if\s+[^'"\n]{0,256}?\belse\s+(?:'([^']+)'|"([^"]+)")/

function quotedStrings(tuple: string): string[] {
  return [...tuple.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2] ?? '')
}

/** Whether the template carries a reasoning_effort control at all, readable levels or not. */
export function mentionsReasoningEffort(template: string): boolean {
  return template.includes('reasoning_effort')
}

/** The levels the template's `reasoning_effort not in (...)` check accepts. Undefined when none can be read:
 *  no mention, a mention without such a list (gpt-oss sets its own default), or a template too large to search. */
export function extractReasoningLevels(template: string): ReasoningLevels | undefined {
  if (template.length > MAX_TEMPLATE_CHARS) return undefined
  const tuple = LEVEL_TUPLE.exec(template)
  const efforts = tuple ? quotedStrings(tuple[1]!) : []
  if (efforts.length === 0) return undefined
  const match = DEFAULT_FILTER.exec(template) ?? DEFAULT_CONDITIONAL.exec(template)
  const defaultEffort = match?.[1] ?? match?.[2] ?? null
  return { efforts, defaultEffort }
}

/** The one place a ModelEntry's level fields become a ReasoningLevels. */
export function reasoningLevelsOf(entry: { reasoningEfforts?: string[]; reasoningEffortDefault?: string | null }): ReasoningLevels | undefined {
  if (!entry.reasoningEfforts?.length) return undefined
  return { efforts: entry.reasoningEfforts, defaultEffort: entry.reasoningEffortDefault ?? null }
}
