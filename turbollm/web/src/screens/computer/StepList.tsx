// The steps of a run: one line each, with the reason and the page picture behind a press.
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import type { Run, RunState, RunStep } from '../../../../src/contract/computer'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible'
import { cn } from '../../lib/utils'
import { actionName, isActive } from './labels'
import { Picture, Shown } from './parts'
import type { StepView } from './view-state'

/** Results that say the action did not happen as asked. Any other word but these is a failure message. */
const HELD_BACK = ['denied', 'blocked', 'missing', 'changed']

const TAIL_TEXTS: Partial<Record<RunState, string>> = {
  running: 'Working…', waiting_approval: 'Waiting for your approval', waiting_user: 'Waiting for you',
}

const decisionText = (step: RunStep) => `You chose ${step.decision === 'allow' ? 'Allow' : 'Deny'}`

function Result({ result, open }: { result: string; open: boolean }) {
  const done = result === 'done'
  const failure = !done && result !== 'answered' && !HELD_BACK.includes(result)
  return (
    <span data-testid="computer-step-result"
      className={cn(
        'shrink-0',
        failure && 'min-w-0 max-w-[45%] text-[color:var(--err)]',
        failure && (open ? 'break-words' : 'truncate'),
        HELD_BACK.includes(result) && 'text-[color:var(--warn)]',
        result === 'answered' && 'text-muted',
      )}>
      {done && <Check size={14} aria-hidden className="text-[color:var(--ok)]" />}
      <span className={cn(done && 'sr-only')}><Shown text={result} /></span>
    </span>
  )
}

function Details({ runId, step }: { runId: string; step: RunStep }) {
  return (
    <div className="pb-2 pl-10 pr-3">
      {step.decision && <p className="text-[12px] text-muted md:hidden">{decisionText(step)}</p>}
      {step.reason && (
        <p className="break-words text-[13px] text-muted" data-testid="computer-step-reason"><Shown text={step.reason} /></p>
      )}
      {step.answer && <p className="break-words text-[13px]">Your answer: <Shown text={step.answer} /></p>}
      {step.picture && <Picture runId={runId} name={step.picture} alt={`The page at step ${step.n}`} testId="computer-step-picture" />}
    </div>
  )
}

interface RowProps {
  runId: string
  step: RunStep
  open: boolean
  onToggle: () => void
}

function Row({ runId, step, open, onToggle }: RowProps) {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <li data-testid="computer-step" data-step={step.n} className="border-b border-border last:border-b-0">
      <button type="button" data-testid="computer-step-toggle" aria-expanded={open} onClick={onToggle}
        className="flex min-h-8 w-full items-center gap-2 px-2 py-1 text-left text-[13px]">
        <span className="w-6 shrink-0 text-right tabular-nums text-faint">{step.n}</span>
        <span className="shrink-0 font-medium text-ink" data-testid="computer-step-action">{actionName(step.action)}</span>
        <span className={cn('min-w-0 flex-1 text-ink', open ? 'break-all' : 'truncate')} data-testid="computer-step-target">
          <Shown text={step.target} />
        </span>
        {step.decision && <span className="hidden shrink-0 text-[12px] text-muted md:inline">{decisionText(step)}</span>}
        <Result result={step.result} open={open} />
        <Chevron size={12} aria-hidden className="shrink-0 text-faint" />
      </button>
      {open && <Details runId={runId} step={step} />}
    </li>
  )
}

export function StepList({ run, view }: { run: Run; view: StepView }) {
  const active = isActive(run.state)
  const count = run.steps.length
  if (!active && count === 0) return null
  return (
    // With no step yet there is nothing to fold away.
    <Collapsible open={count === 0 || view.groupOpen} onOpenChange={view.setGroupOpen}>
      {count > 0 && (
        <CollapsibleTrigger data-testid="computer-steps-toggle" className="mb-1.5 flex items-center gap-1 text-[13px] text-muted">
          {view.groupOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          {count === 1 ? '1 step' : `${count} steps`}
        </CollapsibleTrigger>
      )}
      <CollapsibleContent>
        <div className="rounded-lg border border-border bg-panel-2">
          <ol>
            {run.steps.map((step) => (
              <Row key={step.n} runId={run.id} step={step} open={view.openRows.includes(step.n)}
                onToggle={() => view.toggleRow(step.n)} />
            ))}
          </ol>
          {active && (
            <p className={cn('flex min-h-8 items-center gap-2 px-3 py-1 text-[13px] text-muted', count > 0 && 'border-t border-border')}>
              <span aria-hidden className="tllm-pulse h-2 w-2 rounded-full bg-[color:var(--ok)]" />
              {TAIL_TEXTS[run.state]}
            </p>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
