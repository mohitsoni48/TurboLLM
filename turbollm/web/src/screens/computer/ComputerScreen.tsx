// The Computer screen, shaped like a chat: the list of runs, one run at a time, and the composer at the bottom.
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { MoreHorizontal, PanelLeft } from 'lucide-react'
import type { ComputerOverview, Run } from '../../../../src/contract/computer'
import { Button } from '../../components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { Skeleton } from '../../components/ui/skeleton'
import { clearBrowserData, deleteAllRuns, deleteRun } from '../../lib/computer-api'
import { useComputerAction, useComputerOverview, useComputerRun, useComputerRuns } from '../../lib/computer-queries'
import { RequestDock } from './ApprovalRequest'
import { ConfirmDialog, type Confirmation } from './ConfirmButton'
import { CLEAR_BROWSER_DATA, EMPTY_TEXT, isActive, STATE_NAMES } from './labels'
import { Notices } from './Notices'
import { PastRuns } from './PastRuns'
import { RunView } from './RunView'
import { TaskBox } from './TaskBox'
import { NEW_TASK, shownRunId, useAnnouncedRun, useStepViews } from './view-state'

/** What a screen reader says without being asked: a request, a question or the end of the run. */
function announcement({ state, pending }: Run): string {
  if (pending?.kind === 'approval') return `Approval needed: ${pending.target ?? ''}. Allow or deny.`
  if (pending) return `Waiting for you: ${pending.question ?? ''}`
  return isActive(state) ? '' : `Run ${STATE_NAMES[state].toLowerCase()}.`
}

interface HeaderProps {
  busy: boolean
  anyRuns: boolean
  onOpenRuns: () => void
  onClearBrowserData: () => void
  onDeleteAll: () => void
}

function Header({ busy, anyRuns, onOpenRuns, onClearBrowserData, onDeleteAll }: HeaderProps) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
      <Button variant="ghost" size="iconSm" className="md:hidden" aria-label="Open runs" data-testid="computer-runs-open" onClick={onOpenRuns}>
        <PanelLeft size={16} aria-hidden />
      </Button>
      <h1 className="text-[13px] font-medium text-ink">Computer</h1>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="iconSm" className="ml-auto" aria-label="Computer options" data-testid="computer-options">
            <MoreHorizontal size={16} aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={busy} data-testid="computer-clear-browser-data" onSelect={onClearBrowserData}>
            Clear browser data
          </DropdownMenuItem>
          {anyRuns && (
            <DropdownMenuItem destructive data-testid="computer-delete-all" onSelect={onDeleteAll}>Delete all runs</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}

/** The thread stays at its end while the user is there, and leaves them be once they scroll up. */
function useStickToEnd(run: Run | undefined) {
  const thread = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const follow = useCallback(() => {
    if (atEnd.current && thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }, [])
  const onScroll = useCallback(() => {
    const el = thread.current
    if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }, [])
  const id = run?.id
  const grown = `${run?.steps.length} ${run?.state} ${run?.pending?.id}`
  useLayoutEffect(() => {
    if (id) atEnd.current = true
  }, [id])
  useLayoutEffect(() => {
    if (grown) follow()
  }, [grown, follow])
  return { ref: thread, onScroll, onLoadCapture: follow }
}

function Loading() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  )
}

function Empty() {
  return (
    <div className="flex flex-col items-center gap-2 py-16 text-center">
      <p className="text-[15px] font-medium text-ink">Computer</p>
      <p className="max-w-md text-[13px] text-muted">{EMPTY_TEXT}</p>
    </div>
  )
}

/** What is on screen: the run shown, the active one, and the list they are picked from. */
function useShown() {
  const overview: ComputerOverview | undefined = useComputerOverview(true).data
  const list = useComputerRuns()
  const runs = list.data ?? []
  const activeRun = overview?.activeRun ?? undefined
  const [opened, setOpened] = useState<string>()
  const shownId = shownRunId({ opened, activeRun, runs, listStale: !list.isSuccess || list.isFetching })
  const isActiveShown = !!activeRun && shownId === activeRun.id
  const saved = useComputerRun(isActiveShown ? undefined : shownId)
  const run = isActiveShown ? activeRun : saved.data
  const loading = !overview || list.isLoading || saved.isLoading
  return { overview, runs, listed: list.isSuccess, activeRun, shownId, run, loading, setOpened }
}

export function ComputerScreen() {
  const { overview, runs, listed, activeRun, shownId, run, loading, setOpened } = useShown()
  const announced = useAnnouncedRun(activeRun, run)
  const stepView = useStepViews()
  const [task, setTask] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [asked, setAsked] = useState<Confirmation>()
  const taskBox = useRef<HTMLTextAreaElement>(null)
  const thread = useStickToEnd(run)
  const clear = useComputerAction(clearBrowserData)
  const remove = useComputerAction(deleteRun)
  const removeAll = useComputerAction(deleteAllRuns)
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const show = (opened: string | undefined) => {
    setOpened(opened)
    closeDrawer()
  }
  const elsewhere = !!activeRun && shownId !== activeRun.id
  const clearBrowser = () => clear.mutate(undefined)
  return (
    <div data-testid="computer-screen" className="flex h-full overflow-hidden">
      <PastRuns runs={runs} loaded={listed} activeId={activeRun?.id} shownId={shownId} drawerOpen={drawerOpen}
        onClose={closeDrawer} onOpen={show} onNew={() => show(NEW_TASK)}
        onDelete={(runId) => setAsked({
          question: 'Delete this run?', detail: 'The run and its pictures are removed.', confirmId: 'computer-delete-confirm',
          confirmLabel: 'Delete', onConfirm: () => remove.mutate(runId),
        })} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header busy={!!activeRun} anyRuns={runs.length > 0} onOpenRuns={() => setDrawerOpen(true)}
          onClearBrowserData={() => setAsked({ ...CLEAR_BROWSER_DATA, onConfirm: clearBrowser })}
          onDeleteAll={() => setAsked({
            question: 'Delete all runs?', detail: 'Every saved run and its pictures are removed.', confirmId: 'computer-delete-confirm',
            confirmLabel: 'Delete all', onConfirm: () => removeAll.mutate(undefined),
          })} />
        {/* Always on the page, so that what is put into it later is announced. */}
        <p role="status" className="sr-only">{announced ? announcement(announced) : ''}</p>
        {/* Positioned, so that screen-reader-only text inside it is clipped here and never makes the page scroll. */}
        <div className="relative min-h-0 flex-1 overflow-y-auto" {...thread}>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-4 md:px-8 md:py-6">
            {run && (
              <RunView key={run.id} run={run} steps={stepView(run)}
                onRunAgain={activeRun ? undefined : () => {
                  setTask(run.task)
                  taskBox.current?.focus()
                }} />
            )}
            {!run && (loading ? <Loading /> : <Empty />)}
          </div>
        </div>
        <div className="mx-auto w-full max-w-3xl px-3 pb-3 md:px-8">
          <Notices overview={overview} onClear={clearBrowser} />
          {!elsewhere && activeRun?.pending && <RequestDock key={activeRun.pending.id} runId={activeRun.id} request={activeRun.pending} />}
          <TaskBox overview={overview} elsewhere={elsewhere} onView={() => show(activeRun?.id)} task={task} onTask={setTask}
            onStarted={() => show(undefined)} inputRef={taskBox} />
        </div>
      </div>
      <ConfirmDialog asked={asked} onClose={() => setAsked(undefined)} />
    </div>
  )
}
