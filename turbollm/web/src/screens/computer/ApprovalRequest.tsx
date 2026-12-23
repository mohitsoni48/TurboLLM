import { useRef, useState, type KeyboardEvent } from 'react'
import type { PendingRequest } from '../../../../src/contract/computer'
import { Button, type ButtonProps } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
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

function Details({ runId, request }: Props) {
  const [revealed, setRevealed] = useState(false)
  const { site, target, risks, text, sensitive, picture } = request
  return (
    <>
      <HiddenWarning values={[site, target, text]} />
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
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
      {picture && <Picture runId={runId} name={picture} alt="The page as it is now" testId="computer-approval-picture" />}
    </>
  )
}

export function ApprovalRequest({ runId, request }: Props) {
  const answer = useComputerAction((input: Answer) => answerRequest(runId, request.id, input))
  return (
    <div data-testid="computer-approval" className="rounded-[var(--radius-md)] border border-[color:var(--warn)] p-3">
      <h3 className="text-[14px] font-medium text-ink">Allow this action?</h3>
      <Details runId={runId} request={request} />
      <div className="mt-3 flex gap-2">
        <FreshKeyButton data-testid="computer-allow" onClick={() => answer.mutate({ action: 'allow' })}>Allow</FreshKeyButton>
        <FreshKeyButton data-testid="computer-deny" variant="outline" onClick={() => answer.mutate({ action: 'deny' })}>Deny</FreshKeyButton>
      </div>
    </div>
  )
}

/** A question to type a reply to, or a request to do something in the browser and then continue. */
export function QuestionRequest({ runId, request }: Props) {
  const [text, setText] = useState('')
  const answer = useComputerAction((input: Answer) => answerRequest(runId, request.id, input))
  return (
    <div data-testid="computer-question" className="rounded-[var(--radius-md)] border border-[color:var(--warn)] p-3">
      <HiddenWarning values={[request.question]} />
      <p className="whitespace-pre-wrap break-words text-[14px] text-ink"><Shown text={request.question ?? ''} /></p>
      {request.picture && <Picture runId={runId} name={request.picture} alt="The page as it is now" testId="computer-question-picture" />}
      {request.kind === 'continue' ? (
        <FreshKeyButton className="mt-3" data-testid="computer-continue" onClick={() => answer.mutate({ action: 'continue' })}>Continue</FreshKeyButton>
      ) : (
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) answer.mutate({ action: 'answer', text }) }}>
          <Input data-testid="computer-answer" aria-label="Your answer" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" disabled={!text.trim()}>Answer</Button>
        </form>
      )}
    </div>
  )
}
