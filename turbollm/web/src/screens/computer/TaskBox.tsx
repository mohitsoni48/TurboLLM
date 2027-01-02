// The composer at the bottom: the task box, the reply box, or the active run's state with Stop.
import { useLayoutEffect, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Loader2, SendHorizontal, Square } from 'lucide-react'
import type { ComputerOverview, Run, RunTarget } from '../../../../src/contract/computer'
import { Button } from '../../components/ui/button'
import { answerRequest, startRun, stopRun } from '../../lib/computer-api'
import { useComputerAction } from '../../lib/computer-queries'
import { cn } from '../../lib/utils'
import { LIMITS_TEXT } from './labels'

interface BoxProps {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  label: string
  placeholder: string
  testId: string
  disabled?: boolean
}

/** Enter sends and Shift+Enter is a new line. A repeating Enter does neither: it began before the box was looked at. */
function Box({ value, onChange, onSubmit, inputRef, label, placeholder, testId, disabled }: BoxProps) {
  useLayoutEffect(() => {
    const box = inputRef.current
    if (!box) return
    box.style.height = 'auto'
    // Empty, it is one row again: a long placeholder does not grow it.
    if (value) box.style.height = `${box.scrollHeight}px`
  }, [value, inputRef])
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (!e.repeat) onSubmit()
  }
  return (
    <textarea ref={inputRef} rows={1} value={value} disabled={disabled} aria-label={label} placeholder={placeholder}
      data-testid={testId} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown}
      className="max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] text-ink outline-none disabled:opacity-50" />
  )
}

function Frame({ warn, children }: { warn?: boolean; children: ReactNode }) {
  return (
    <div data-testid="computer-composer"
      className={cn(
        'flex items-end gap-2 rounded-[var(--radius-lg)] border bg-panel p-2 shadow-[var(--shadow-2)] focus-within:border-[color:var(--accent)]',
        warn ? 'border-[color:var(--warn)]' : 'border-border',
      )}>
      {children}
    </div>
  )
}

function Send({ label, testId, disabled, onClick }: { label: string; testId?: string; disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" size="icon" aria-label={label} data-testid={testId} disabled={disabled} onClick={onClick}>
      <SendHorizontal size={16} aria-hidden />
    </Button>
  )
}

/** `short` keeps only the icon on a phone, so that a reply box beside it keeps its width. */
function Stop({ runId, short }: { runId: string; short?: boolean }) {
  const stop = useComputerAction(stopRun)
  return (
    <Button type="button" variant="destructive" size="sm" className="shrink-0" aria-label="Stop" data-testid="computer-stop"
      onClick={() => stop.mutate(runId)}>
      <Square size={12} aria-hidden />
      <span className={cn(short && 'max-sm:hidden')}>Stop</span>
    </Button>
  )
}

function statusText({ state, pending, steps }: Run): string {
  if (pending?.kind === 'approval' || state === 'waiting_approval') return 'Waiting for your approval'
  if (state === 'waiting_user') return 'Waiting for you'
  const step = steps.at(-1)?.n
  return step ? `Working · step ${step}` : 'Working'
}

function Status({ run, elsewhere, onView }: { run: Run; elsewhere: boolean; onView: () => void }) {
  const waiting = run.state !== 'running'
  return (
    <Frame>
      <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-2 text-[13px] text-ink">
        {waiting
          ? <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[color:var(--warn)]" />
          : <Loader2 size={14} aria-hidden className="shrink-0 animate-spin text-[color:var(--accent)]" />}
        <span className="truncate" data-testid="computer-active-state">{statusText(run)}</span>
      </div>
      {elsewhere && (
        <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label="View the running task"
          data-testid="computer-view-active" onClick={onView}>
          View
        </Button>
      )}
      <Stop runId={run.id} />
    </Frame>
  )
}

/** The reply to the active run's question. What is typed is kept for that question only, and only here. */
function Reply({ run, requestId, inputRef }: { run: Run; requestId: string; inputRef: RefObject<HTMLTextAreaElement | null> }) {
  const [draft, setDraft] = useState({ requestId, text: '' })
  const text = draft.requestId === requestId ? draft.text : ''
  const answer = useComputerAction(async (reply: string) => {
    await answerRequest(run.id, requestId, { action: 'answer', text: reply })
    setDraft({ requestId, text: '' })
  })
  const ready = !!text.trim() && !answer.isPending
  const send = () => { if (ready) answer.mutate(text) }
  return (
    <Frame warn>
      <Box value={text} onChange={(value) => setDraft({ requestId, text: value })} onSubmit={send} inputRef={inputRef}
        label="Your answer" placeholder="Reply to the browser agent" testId="computer-answer" />
      <Stop runId={run.id} short />
      <Send label="Answer" disabled={!ready} onClick={send} />
    </Frame>
  )
}

/** Where a task runs: the agent's own browser window, or this machine's screen. */
function Target({ target, onTarget, screenAvailable, note }: {
  target: RunTarget
  onTarget: (target: RunTarget) => void
  screenAvailable: boolean
  note?: string
}) {
  const choice = (id: RunTarget, label: string, disabled: boolean) => (
    <Button key={id} type="button" size="sm" variant={target === id ? 'outline' : 'ghost'} aria-pressed={target === id}
      data-testid={`computer-target-${id}`} disabled={disabled} onClick={() => onTarget(id)}>
      {label}
    </Button>
  )
  return (
    <div role="group" aria-label="Where the task runs" className="mb-1.5 flex items-center gap-1 px-1">
      {choice('browser', 'Browser', false)}
      {choice('screen', 'This screen', !screenAvailable)}
      {!screenAvailable && note ? <span className="truncate text-[11px] text-faint" data-testid="computer-screen-note">{note}</span> : null}
    </div>
  )
}

interface TaskProps {
  /** Whether a browser task can start. Undefined until the daemon has said: the box takes typing meanwhile, and Start
   *  waits for the answer. */
  available: boolean | undefined
  /** Whether this machine's own screen can be controlled, and why not when it cannot. It needs no browser. */
  screenAvailable?: boolean
  /** Without a model neither kind of task can start. */
  hasModel: boolean
  screenNote?: string
  task: string
  onTask: (task: string) => void
  onStarted: () => void
  inputRef: RefObject<HTMLTextAreaElement | null>
}

function Task({ available, screenAvailable, hasModel, screenNote, task, onTask, onStarted, inputRef }: TaskProps) {
  const [target, setTarget] = useState<RunTarget>('browser')
  const start = useComputerAction(async (text: string) => {
    await startRun(text, target)
    onTask('')
    onStarted()
  })
  const onScreen = target === 'screen' && screenAvailable === true
  const startable = onScreen ? hasModel : target === 'browser' ? available : false
  const ready = !!startable && !!task.trim() && !start.isPending
  const send = () => { if (ready) start.mutate(task.trim()) }
  const where = onScreen ? 'the screen agent' : 'the browser agent'
  return (
    <>
      <Target target={target} onTarget={setTarget} screenAvailable={screenAvailable === true} note={screenNote} />
      <Frame>
        <Box value={task} onChange={onTask} onSubmit={send} inputRef={inputRef} disabled={startable === false}
          label={`Task for ${where}`} placeholder={onScreen ? 'What should the agent do on this screen?' : 'What should the browser agent do?'}
          testId="computer-task" />
        <Send label="Start" testId="computer-start" disabled={!ready} onClick={send} />
      </Frame>
    </>
  )
}

interface Props extends Omit<TaskProps, 'available' | 'screenAvailable' | 'hasModel' | 'screenNote'> {
  overview: ComputerOverview | undefined
  /** The run on screen is not the active one. */
  elsewhere: boolean
  onView: () => void
}

function Current({ overview, elsewhere, onView, ...task }: Props) {
  const run = overview?.activeRun
  if (!run) {
    return (
      <Task available={overview?.startAvailable} screenAvailable={overview?.screenAvailable} screenNote={overview?.screenNote}
        hasModel={!overview?.texts.includes('no-model')} {...task} />
    )
  }
  if (!elsewhere && run.pending?.kind === 'question') {
    return <Reply run={run} requestId={run.pending.id} inputRef={task.inputRef} />
  }
  return <Status run={run} elsewhere={elsewhere} onView={onView} />
}

export function TaskBox(props: Props) {
  return (
    <>
      <Current {...props} />
      <p className="mt-1.5 px-1 text-[11px] text-faint" data-testid="computer-limits">{LIMITS_TEXT}</p>
    </>
  )
}
