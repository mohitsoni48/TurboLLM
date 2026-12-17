// The reasoning-effort levels a model accepts: the web mirror of turbollm/src/models/reasoning-levels.ts
// (`reasoningLevelsOf`) and turbollm/src/chat/reasoning-effort.ts (`fitReasoningEffort`). The daemon is the
// authority and fits every request itself; the web only decides which stops to show and which one to mark.
// Saved levels (localStorage, the code session override) are never rewritten by any of this.

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh'

export interface ReasoningLevels {
  efforts: string[]
  defaultEffort: string | null
}

/** What a model entry (local, or a linked host's advertised one) says about reasoning effort. */
export interface ReasoningLevelFields {
  reasoningEffort?: boolean
  reasoningEfforts?: string[]
  reasoningEffortDefault?: string | null
}

/** Where the control rests when nothing is chosen and the model names no levels: Qwen3.8's default. */
export const LEGACY_DEFAULT_EFFORT: ReasoningEffort = 'xhigh'

/** The levels that rank on the low-to-xhigh scale; 'off' is a level of a template, never a depth. */
const DEPTH_ORDER: readonly string[] = ['low', 'medium', 'high', 'xhigh']

const STORED_VALUES: readonly string[] = ['off', ...DEPTH_ORDER]

/** The one place a model entry's level fields become a ReasoningLevels. */
export function reasoningLevelsOf(entry: Pick<ReasoningLevelFields, 'reasoningEfforts' | 'reasoningEffortDefault'>): ReasoningLevels | undefined {
  if (!entry.reasoningEfforts?.length) return undefined
  return { efforts: entry.reasoningEfforts, defaultEffort: entry.reasoningEffortDefault ?? null }
}

/** Whether the effort control belongs on this model: a local model's own flag, or levels (which a remote model
 *  from a host new enough to advertise them carries, and an old host's never does). */
export function hasReasoningControl(entry: ReasoningLevelFields | undefined): boolean {
  return !!entry && (entry.reasoningEffort === true || reasoningLevelsOf(entry) !== undefined)
}

/** The control for the model a screen targets: a linked host's advertised levels when the target is remote (pass no
 *  `entry` then: a remote model has none of its own), else the local entry's own flag and levels. */
export function reasoningControlOf(entry: ReasoningLevelFields | undefined, remoteLevels?: ReasoningLevels): { shown: boolean; levels: ReasoningLevels | undefined } {
  if (remoteLevels) return { shown: true, levels: remoteLevels }
  return { shown: hasReasoningControl(entry), levels: entry && reasoningLevelsOf(entry) }
}

/** A stored or typed value as a ReasoningEffort, undefined for anything else. */
export function parseStoredReasoningEffort(raw: unknown): ReasoningEffort | undefined {
  return typeof raw === 'string' && STORED_VALUES.includes(raw) ? (raw as ReasoningEffort) : undefined
}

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

function rankableLevels(levels: ReasoningLevels): string[] {
  return levels.efforts.filter((level) => DEPTH_ORDER.includes(level))
}

/** What the daemon puts in `chat_template_kwargs.reasoning_effort` for `effort` on a model accepting `levels`:
 *  the nearest accepted level, or undefined when that is the model's own default (the template applies it
 *  unasked) or the model accepts no depth at all. 'off' always means thinking off. With no levels, the effort as
 *  asked, except 'high', which only Qwen3.8's 'xhigh' ever answered to. A default outside the accepted levels is
 *  no default. */
export function fitReasoningEffort(effort: ReasoningEffort, levels: ReasoningLevels | undefined): ReasoningEffort | undefined {
  if (effort === 'off') return 'off'
  if (!levels) return effort === 'high' ? 'xhigh' : effort
  const accepted = rankableLevels(levels)
  if (accepted.length === 0) return undefined
  const fitted = accepted.includes(effort) ? effort : nearestAccepted(effort, accepted)
  const modelDefault = levels.defaultEffort !== null && accepted.includes(levels.defaultEffort) ? levels.defaultEffort : null
  return fitted === modelDefault ? undefined : (fitted as ReasoningEffort)
}

/** The stop to mark for a stored value: the value fitted to the levels (a default is a stop like any other),
 *  or the model's own default when nothing is stored. */
export function displayedReasoningEffort(stored: ReasoningEffort | undefined, levels: ReasoningLevels | undefined): ReasoningEffort {
  const accepted = levels ? rankableLevels(levels) : []
  if (!levels || accepted.length === 0) {
    if (stored === undefined) return LEGACY_DEFAULT_EFFORT
    return stored === 'high' ? 'xhigh' : stored
  }
  if (stored === 'off') return 'off'
  const wanted = stored ?? (levels.defaultEffort !== null && accepted.includes(levels.defaultEffort) ? (levels.defaultEffort as ReasoningEffort) : LEGACY_DEFAULT_EFFORT)
  return (accepted.includes(wanted) ? wanted : nearestAccepted(wanted, accepted)) as ReasoningEffort
}

/** The stops the slider offers: Off, then the model's depth levels low to xhigh. No levels: Qwen3.8's three. */
export function reasoningStops(levels: ReasoningLevels | undefined): ReasoningEffort[] {
  const accepted = levels ? rankableLevels(levels) : []
  const depths = accepted.length > 0 ? DEPTH_ORDER.filter((level) => accepted.includes(level)) : ['low', 'medium', 'xhigh']
  return ['off', ...(depths as ReasoningEffort[])]
}
