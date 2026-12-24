// One run as a chat exchange: the user's task, then the agent's reply.
import { useState } from 'react'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import type { Run, RunState } from '../../../../src/contract/computer'
import { copyToClipboard } from '../../lib/clipboard'
import { cn } from '../../lib/utils'
import {
  day, INTERRUPTED_TEXT, isActive, NO_ANSWER_TEXT, REASON_TEXTS, RUN_AGAIN_TEXT, RUN_ENDED_TEXT, STATE_NAMES,
} from './labels'
import { Shown } from './parts'
import { StepList } from './StepList'
import type { StepView } from './view-state'

const DOTS: Record<RunState, string> = {
  running: 'tllm-pulse bg-[color:var(--ok)]',
  waiting_approval: 'tllm-pulse bg-[color:var(--warn)]',
  waiting_user: 'tllm-pulse bg-[color:var(--warn)]',
  finished: 'bg-[color:var(--ok)]',
  failed: 'bg-[color:var(--err)]',
  stopped: 'bg-[color:var(--muted)]',
  interrupted: 'bg-[color:var(--muted)]',
}

function Meta({ run }: { run: Run }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-panel-2 px-2 py-0.5 leading-none">
        <span aria-hidden className={cn('h-2 w-2 rounded-full', DOTS[run.state])} />
        <span data-testid="computer-run-state">{STATE_NAMES[run.state]}</span>
      </span>
      <span className="min-w-0 break-words">{run.model} · {day(run.startedAt)}</span>
    </div>
  )
}

function Outcome({ run }: { run: Run }) {
  return (
    <>
      {run.answer && (
        <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.6] text-ink" data-testid="computer-run-answer">
          <Shown text={run.answer} />
        </p>
      )}
      {run.state === 'finished' && !run.answer && <p className="text-[13px] text-muted">{NO_ANSWER_TEXT}</p>}
      {run.reason && (
        <p data-testid="computer-run-reason"
          className="rounded-md border border-[color:var(--err)] bg-[color-mix(in_srgb,var(--err)_8%,transparent)] px-3 py-2 text-[13px] text-[color:var(--err)]">
          {REASON_TEXTS[run.reason]}
        </p>
      )}
      {run.state === 'interrupted' && <p className="text-[13px] text-muted">{INTERRUPTED_TEXT}</p>}
    </>
  )
}

/** Not the shared CopyButton: that one reports each press as telemetry, and Computer sends none. */
function CopyAnswer({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    copyToClipboard(text)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => toast.error('That did not work.'))
  }
  const Icon = copied ? Check : Copy
  return (
    <button type="button" className="rounded p-1 hover:text-ink" title={copied ? 'Copied!' : 'Copy'}
      aria-label={copied ? 'Copied' : 'Copy'} onClick={copy}>
      <Icon size={13} aria-hidden />
    </button>
  )
}

function Ending({ run, onRunAgain }: { run: Run; onRunAgain: (() => void) | undefined }) {
  return (
    <>
      <div className="hover-actions flex gap-1 text-muted focus-within:opacity-100">
        {run.answer && <CopyAnswer text={run.answer} />}
        <button type="button" data-testid="computer-run-again" className="rounded p-1 hover:text-ink disabled:opacity-40"
          title={RUN_AGAIN_TEXT} aria-label={RUN_AGAIN_TEXT} disabled={!onRunAgain} onClick={onRunAgain}>
          <RefreshCw size={13} aria-hidden />
        </button>
      </div>
      <p data-testid="computer-run-ended" className="border-t border-border pt-3 text-center text-[11px] text-faint">
        {RUN_ENDED_TEXT}
      </p>
    </>
  )
}

interface Props {
  run: Run
  steps: StepView
  /** Absent while a run is active: no other task can be started then. */
  onRunAgain: (() => void) | undefined
}

export function RunView({ run, steps, onRunAgain }: Props) {
  return (
    <section data-testid="computer-run" className="flex flex-col gap-6">
      <div data-testid="computer-run-task"
        className="max-w-[85%] self-end whitespace-pre-wrap break-words rounded-[var(--radius-lg)] bg-accent px-4 py-2.5 text-[15px] leading-[1.6] text-on-accent">
        <Shown text={run.task} />
      </div>
      <div className="group flex min-w-0 flex-col gap-3">
        <Meta run={run} />
        <StepList run={run} view={steps} />
        <Outcome run={run} />
        {!isActive(run.state) && <Ending run={run} onRunAgain={onRunAgain} />}
      </div>
    </section>
  )
}
