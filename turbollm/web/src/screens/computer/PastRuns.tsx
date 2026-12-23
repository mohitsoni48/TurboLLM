import type { RunSummary } from '../../../../src/contract/computer'
import { deleteAllRuns, deleteRun } from '../../lib/computer-api'
import { useComputerAction } from '../../lib/computer-queries'
import { ConfirmButton } from './ConfirmButton'
import { STATE_NAMES } from './labels'
import { Shown } from './parts'

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

interface Props {
  runs: RunSummary[]
  activeId: string | undefined
  onOpen: (runId: string) => void
}

export function PastRuns({ runs, activeId, onOpen }: Props) {
  const remove = useComputerAction(deleteRun)
  const removeAll = useComputerAction(deleteAllRuns)
  return (
    <section data-testid="computer-history" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-medium text-ink">Past runs</h2>
        {runs.length > 0 && (
          <ConfirmButton variant="outline" size="sm" data-testid="computer-delete-all" confirmId="computer-delete-confirm"
            question="Delete all runs?" detail="Every saved run and its pictures are removed." onConfirm={() => removeAll.mutate(undefined)}>
            Delete all
          </ConfirmButton>
        )}
      </div>
      <ul>
        {runs.map((run) => (
          <li key={run.id} data-testid="computer-history-item" data-run={run.id} className="flex items-center gap-3 border-b border-border py-2 last:border-b-0">
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpen(run.id)}>
              <span className="block truncate text-[14px] text-ink"><Shown text={run.task} /></span>
              <span className="block text-[12px] text-muted">{STATE_NAMES[run.state]} · {run.model} · {day(run.startedAt)}</span>
            </button>
            <ConfirmButton variant="ghost" size="sm" data-testid="computer-delete-run" confirmId="computer-delete-confirm"
              disabled={run.id === activeId} question="Delete this run?" detail="The run and its pictures are removed."
              onConfirm={() => remove.mutate(run.id)}>
              Delete
            </ConfirmButton>
          </li>
        ))}
      </ul>
    </section>
  )
}
