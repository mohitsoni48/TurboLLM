import { useState } from 'react'
import { useComputerOverview, useComputerRun, useComputerRuns } from '../../lib/computer-queries'
import { useDocumentScroll } from '../../lib/scroll-mode'
import { PastRuns } from './PastRuns'
import { RunView } from './RunView'
import { TaskBox } from './TaskBox'

export function ComputerScreen() {
  useDocumentScroll()
  const overview = useComputerOverview(true).data
  const runs = useComputerRuns().data ?? []
  const [opened, setOpened] = useState<string>()
  const activeRun = overview?.activeRun ?? undefined
  // A run that starts takes the view; otherwise the one the user opened, or the newest.
  const shownId = activeRun?.id ?? (runs.some((run) => run.id === opened) ? opened : runs[0]?.id)
  const saved = useComputerRun(activeRun ? undefined : shownId).data
  return (
    <div data-testid="computer-screen" className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4">
      <h1 className="text-[18px] font-semibold text-ink">Computer</h1>
      <TaskBox overview={overview} />
      <RunView run={activeRun ?? saved} />
      <PastRuns runs={runs} activeId={activeRun?.id} onOpen={setOpened} />
    </div>
  )
}
