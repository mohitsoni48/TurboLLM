// The list of runs: a column on a wide screen, a drawer on a narrow one.
import { MoreHorizontal, Plus } from 'lucide-react'
import type { RunSummary } from '../../../../src/contract/computer'
import { Button } from '../../components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { useBackableOverlay } from '../../lib/use-backable-overlay'
import { cn } from '../../lib/utils'
import { BUSY_TEXT, day, isActive, STATE_NAMES } from './labels'
import { Shown } from './parts'

interface RowProps {
  run: RunSummary
  shown: boolean
  active: boolean
  onOpen: () => void
  onDelete: () => void
}

function Row({ run, shown, active, onOpen, onDelete }: RowProps) {
  const running = active && isActive(run.state)
  return (
    <li data-testid="computer-history-item" data-run={run.id}
      className={cn(
        'group relative flex items-center rounded-md transition-colors',
        shown ? 'bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]' : 'hover:bg-panel',
      )}>
      <button type="button" aria-current={shown || undefined} className="flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2 text-left" onClick={onOpen}>
        <span className="block truncate text-[13px] font-medium text-ink"><Shown text={run.task} /></span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-faint">
          {running && (
            <span aria-hidden className={cn('tllm-pulse h-2 w-2 shrink-0 rounded-full',
              run.state === 'running' ? 'bg-[color:var(--ok)]' : 'bg-[color:var(--warn)]')} />
          )}
          <span className="truncate">{STATE_NAMES[run.state]} · {run.model} · {day(run.startedAt)}</span>
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid="computer-run-menu" aria-label="Run options"
            className="hover-actions mr-1 shrink-0 rounded p-1.5 text-muted hover:text-ink focus-visible:opacity-100 data-[state=open]:opacity-100">
            <MoreHorizontal size={14} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem destructive disabled={active} data-testid="computer-delete-run" onSelect={onDelete}>Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}

interface Props {
  runs: RunSummary[]
  /** The list has been read, so having none is worth saying. */
  loaded: boolean
  activeId: string | undefined
  shownId: string | undefined
  drawerOpen: boolean
  onClose: () => void
  onOpen: (runId: string) => void
  onNew: () => void
  onDelete: (runId: string) => void
}

export function PastRuns({ runs, loaded, activeId, shownId, drawerOpen, onClose, onOpen, onNew, onDelete }: Props) {
  useBackableOverlay(drawerOpen, onClose)
  return (
    <>
      {drawerOpen && <div aria-hidden className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={onClose} />}
      {/* Closed on a narrow screen it is also invisible, so that nothing in it can be reached off screen. */}
      <aside data-testid="computer-history" onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}
        className={cn(
          'flex w-[84vw] max-w-[300px] shrink-0 flex-col border-r border-border bg-panel-2 transition-[transform,visibility] md:w-[260px]',
          'max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:shadow-[var(--shadow-2)]',
          !drawerOpen && 'max-md:invisible max-md:-translate-x-full',
        )}>
        <div className="p-2" title={activeId ? BUSY_TEXT : undefined}>
          <Button variant="outline" size="sm" className="w-full" disabled={!!activeId} onClick={onNew}>
            <Plus size={14} aria-hidden />
            New task
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {loaded && runs.length === 0 && <p className="px-3 py-2 text-[12px] text-faint">No runs yet.</p>}
          <ul className="flex flex-col gap-0.5">
            {runs.map((run) => (
              <Row key={run.id} run={run} shown={run.id === shownId} active={run.id === activeId}
                onOpen={() => onOpen(run.id)} onDelete={() => onDelete(run.id)} />
            ))}
          </ul>
        </div>
      </aside>
    </>
  )
}
