// The composer's `/` and `@` suggestion list (MGCH-C-011, MGCH-C-012, MGCH-C-018): /image and /video with their hints
// above the skills a command does not shadow.
import { cn } from '../../lib/utils'
import type { Suggestion } from './useComposerCommands'

export function ComposerSuggestions({ suggestions, highlighted, onChoose }: { suggestions: Suggestion[]; highlighted: number; onChoose: (suggestion: Suggestion) => void }) {
  return (
    <div data-testid="chat.composer.suggestions" className="absolute bottom-full left-0 z-30 mb-2 w-full max-w-sm overflow-hidden rounded-lg border border-border bg-panel shadow-[var(--shadow-2)]">
      {suggestions.map((suggestion, i) => (
        <button
          key={suggestion.key}
          type="button"
          data-testid={suggestion.testId}
          onClick={() => onChoose(suggestion)}
          className={cn('flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-[13px]', i === highlighted ? 'bg-panel-2' : 'hover:bg-panel-2')}
        >
          <span className="text-ink">{suggestion.token}</span>
          {suggestion.hint && <span className="text-[12px] text-muted">{suggestion.hint}</span>}
        </button>
      ))}
    </div>
  )
}
