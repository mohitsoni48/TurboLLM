// The request dock: what the active run is waiting on, pinned above the composer.
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PendingRequest } from '../../../../src/contract/computer'
import { Button, type ButtonProps } from '../../components/ui/button'
import { answerRequest, type Answer } from '../../lib/computer-api'
import { useComputerAction } from '../../lib/computer-queries'
import { RISK_NAMES } from './labels'
import { HiddenWarning, Picture, Shown } from './parts'

/** A button only a key pressed on it can press: a key held down since before the request appeared does nothing. */
function FreshKeyButton(props: ButtonProps) {
  const pressed = useRef(false)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) e.preventDefault()
    else pressed.current = true
  }
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === ' ' && !pressed.current) e.preventDefault()
    pressed.current = false
  }
  return <Button {...props} onKeyDown={onKeyDown} onKeyUp={onKeyUp} />
}

interface Props {
  runId: string
  request: PendingRequest
}

const PICTURE_SIZE = 'max-h-32 md:max-h-40'

function Details({ request }: { request: PendingRequest }) {
  const [revealed, setRevealed] = useState(false)
  const { site, target, risks, text, sensitive } = request
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] content-start gap-x-3 gap-y-1 text-[13px]">
      <dt className="text-muted">Site</dt>
      <dd className="break-all" data-testid="computer-approval-site"><Shown text={site ?? ''} /></dd>
      <dt className="text-muted">Target</dt>
      <dd className="break-words" data-testid="computer-approval-target"><Shown text={target ?? ''} /></dd>
      <dt className="text-muted">Why it asks</dt>
      <dd data-testid="computer-approval-risk">{risks?.map((risk) => RISK_NAMES[risk]).join('. ')}</dd>
      {text !== undefined && (
        <>
          <dt className="text-muted">Text</dt>
          <dd className="whitespace-pre-wrap break-words">
            {sensitive && !revealed
              ? <Button size="sm" variant="outline" data-testid="computer-approval-reveal" onClick={() => setRevealed(true)}>Show the text</Button>
              : <span data-testid="computer-approval-text"><Shown text={text} /></span>}
          </dd>
        </>
      )}
    </dl>
  )
}

/** The body scrolls and the buttons never do, so they are on screen at every window size. */
function Dock({ testId, buttons, children }: { testId: string; buttons?: ReactNode; children: ReactNode }) {
  return (
    <div data-testid={testId}
      className="mb-3 flex flex-col rounded-md border border-[color:var(--warn)] bg-[color-mix(in_srgb,var(--warn)_8%,transparent)] text-[13px]">
      <div className="max-h-[min(50vh,26rem)] overflow-y-auto px-3 py-2.5">{children}</div>
      {buttons && <div className="flex gap-2 px-3 pb-2.5">{buttons}</div>}
    </div>
  )
}

const BUTTON_SIZE = 'min-h-10 flex-1 md:min-h-0 md:flex-none'

interface AnswerProps extends Props {
  onAnswer: (answer: Answer) => void
}

function ApprovalRequest({ runId, request, onAnswer }: AnswerProps) {
  const { site, target, text, picture } = request
  return (
    <Dock testId="computer-approval" buttons={(
      <>
        <FreshKeyButton className={BUTTON_SIZE} data-testid="computer-deny" variant="outline" onClick={() => onAnswer({ action: 'deny' })}>Deny</FreshKeyButton>
        <FreshKeyButton className={BUTTON_SIZE} data-testid="computer-allow" onClick={() => onAnswer({ action: 'allow' })}>Allow</FreshKeyButton>
      </>
    )}>
      <h3 className="text-[14px] font-medium text-ink">Allow this action?</h3>
      <HiddenWarning values={[site, target, text]} />
      <div className="mt-2 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
        <Details request={request} />
        {picture && (
          <div className="md:max-w-64">
            <Picture runId={runId} name={picture} alt="The page as it is now" testId="computer-approval-picture" className={PICTURE_SIZE} enlargeable />
          </div>
        )}
      </div>
    </Dock>
  )
}

/** A question, answered in the composer, or a request to do something in the browser and then continue. */
function QuestionRequest({ runId, request, onAnswer }: AnswerProps) {
  return (
    <Dock testId="computer-question" buttons={request.kind === 'continue' && (
      <FreshKeyButton className={BUTTON_SIZE} data-testid="computer-continue" onClick={() => onAnswer({ action: 'continue' })}>Continue</FreshKeyButton>
    )}>
      <HiddenWarning values={[request.question]} />
      <p className="whitespace-pre-wrap break-words text-[14px] text-ink"><Shown text={request.question ?? ''} /></p>
      {request.picture && (
        <Picture runId={runId} name={request.picture} alt="The page as it is now" testId="computer-question-picture" className={PICTURE_SIZE} enlargeable />
      )}
    </Dock>
  )
}

/** Gone as soon as it is answered, so a second press cannot land on it; back if the answer did not arrive. */
export function RequestDock({ runId, request }: Props) {
  const answer = useComputerAction((input: Answer) => answerRequest(runId, request.id, input))
  const answeredByButton = answer.variables && answer.variables.action !== 'answer' && !answer.isError
  if (answeredByButton) return null
  const Request = request.kind === 'approval' ? ApprovalRequest : QuestionRequest
  return <Request runId={runId} request={request} onAnswer={answer.mutate} />
}
