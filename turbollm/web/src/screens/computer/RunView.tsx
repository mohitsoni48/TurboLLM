import type { Run, RunStep } from '../../../../src/contract/computer'
import { Button } from '../../components/ui/button'
import { stopRun } from '../../lib/computer-api'
import { useComputerAction } from '../../lib/computer-queries'
import { ApprovalRequest, QuestionRequest } from './ApprovalRequest'
import { actionName, REASON_TEXTS, STATE_NAMES } from './labels'
import { Picture, Shown } from './parts'

const ACTIVE = ['running', 'waiting_approval', 'waiting_user']

function Step({ runId, step }: { runId: string; step: RunStep }) {
  return (
    <li data-testid="computer-step" data-step={step.n} className="border-b border-border py-2 text-[13px] last:border-b-0">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-muted">{step.n}.</span>
        <span className="font-medium text-ink" data-testid="computer-step-action">{actionName(step.action)}</span>
        <span className="min-w-0 break-all" data-testid="computer-step-target"><Shown text={step.target} /></span>
        <span className="text-muted" data-testid="computer-step-result"><Shown text={step.result} /></span>
        {step.decision && <span className="text-muted">You chose {step.decision === 'allow' ? 'Allow' : 'Deny'}</span>}
      </div>
      {step.reason && <p className="break-words text-muted" data-testid="computer-step-reason"><Shown text={step.reason} /></p>}
      {step.answer && <p className="break-words">Your answer: <Shown text={step.answer} /></p>}
      {step.picture && <Picture runId={runId} name={step.picture} alt={`The page at step ${step.n}`} testId="computer-step-picture" />}
    </li>
  )
}

/** What a screen reader says without being asked: a request, a question or the end of the run. */
function announcement({ state, pending }: Run): string {
  if (pending?.kind === 'approval') return `Approval needed: ${pending.target ?? ''}. Allow or deny.`
  if (pending) return `Waiting for you: ${pending.question ?? ''}`
  return ACTIVE.includes(state) ? '' : `Run ${STATE_NAMES[state].toLowerCase()}.`
}

export function RunView({ run }: { run: Run | undefined }) {
  const stop = useComputerAction(stopRun)
  return (
    <>
      {/* Always on the page, so that what is put into it later is announced. */}
      <p role="status" className="sr-only">{run ? announcement(run) : ''}</p>
      {run && (
        <section data-testid="computer-run" className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-words text-[15px] font-medium text-ink"><Shown text={run.task} /></h2>
              <p className="text-[12px] text-muted" data-testid="computer-run-state">{STATE_NAMES[run.state]}</p>
            </div>
            {ACTIVE.includes(run.state) && (
              <Button variant="destructive" size="sm" data-testid="computer-stop" onClick={() => stop.mutate(run.id)}>Stop</Button>
            )}
          </div>
          {run.reason && <p className="text-[13px] text-[color:var(--err)]" data-testid="computer-run-reason">{REASON_TEXTS[run.reason]}</p>}
          {run.answer && <p className="whitespace-pre-wrap break-words text-[14px]" data-testid="computer-run-answer"><Shown text={run.answer} /></p>}
          {run.pending?.kind === 'approval' && <ApprovalRequest key={run.pending.id} runId={run.id} request={run.pending} />}
          {run.pending && run.pending.kind !== 'approval' && <QuestionRequest key={run.pending.id} runId={run.id} request={run.pending} />}
          <ol>{run.steps.map((step) => <Step key={step.n} runId={run.id} step={step} />)}</ol>
        </section>
      )}
    </>
  )
}
