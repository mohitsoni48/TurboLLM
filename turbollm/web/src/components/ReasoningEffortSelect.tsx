import { Brain } from 'lucide-react'
import {
  displayedReasoningEffort, LEGACY_DEFAULT_EFFORT, reasoningStops, type ReasoningEffort, type ReasoningLevels,
} from '../lib/reasoning-levels'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './ui/dropdown-menu'

// ── Reasoning effort control ─────────────────────────────────────────────────────────
//
// A DIFFERENT control from ThinkingBudgetSlider, not a relabeling of it. That slider sends
// `thinking_budget_tokens` — a real sampler-enforced token cap the TurboQuant llama.cpp fork
// truncates reasoning generation at, and it works on any model that emits <think> tags.
// `reasoning_effort` is a soft, model-TRAINED tendency: it's sent as `chat_template_kwargs.
// reasoning_effort` and only has an effect on the models whose own chat template branches on it
// (Qwen3.8, Qwen4, ...) — see ModelEntry.reasoningEffort / reasoningEfforts, which is what gates
// showing this control instead of the slider in the first place.
//
// The stops are that model's own levels, read from its chat template (the template `raise_exception`s
// on a value it does not list). 'off' is NOT a template value, it's this control's own way of
// disabling thinking entirely (mirrors the old slider's 0 position); the backend (reasoning-effort.ts)
// translates it into `enable_thinking: false` rather than ever sending the literal string "off" as
// `reasoning_effort`. The daemon fits whatever is stored to the model's levels; a stored level the
// model lacks is only DISPLAYED as the nearest stop here, never rewritten.

export type { ReasoningEffort }

const LABELS: Record<ReasoningEffort, string> = {
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  // Qwen's own terminology verbatim for the deepest level, rather than a friendlier name that would hide it.
  xhigh: 'xhigh',
}

// The template's own default when the field is omitted entirely — Qwen3.8's, matching today's
// always-on-thinking behavior, so a user who never touches this control sees no change.
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = LEGACY_DEFAULT_EFFORT

/** Shared with CodeStatsFooter.tsx so the footer's "Reasoning" stat and this control's own
 *  wording can never drift (same rule ThinkingBudgetSlider's formatBudget follows). */
export function reasoningEffortLabel(value: ReasoningEffort): string {
  return LABELS[value] ?? value
}

export function ReasoningEffortSelect({
  value,
  onChange,
  levels,
}: {
  /** The stored choice; undefined when none was made, which rests on the model's own default. */
  value: ReasoningEffort | undefined
  onChange: (v: ReasoningEffort) => void
  levels?: ReasoningLevels
}) {
  const stops = reasoningStops(levels)
  const shown = displayedReasoningEffort(value, levels)
  const active = shown !== displayedReasoningEffort(undefined, levels)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={`Reasoning effort: ${reasoningEffortLabel(shown)} — click to adjust`}
          aria-label="Reasoning effort"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-md transition-colors hover:bg-panel-2"
          style={{ color: active ? 'var(--accent)' : 'var(--faint)' }}
        >
          <Brain size={15} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-3">
        <div className="mb-2 flex items-center justify-between text-[12px]">
          <span className="font-medium text-ink">Reasoning effort</span>
          <span className="text-muted">{reasoningEffortLabel(shown)}</span>
        </div>
        <input
          type="range"
          min={0}
          max={stops.length - 1}
          step={1}
          value={stops.indexOf(shown)}
          onChange={(e) => onChange(stops[Number(e.target.value)]!)}
          className="w-full"
          style={{ accentColor: 'var(--accent)' }}
          aria-label="Reasoning effort"
        />
        <div className="mt-1 flex justify-between text-[10px] text-faint">
          {stops.map((stop) => (
            <span key={stop}>{reasoningEffortLabel(stop)}</span>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
