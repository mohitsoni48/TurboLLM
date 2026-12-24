// What the Computer screen is showing: which run, and which of its steps the user opened or closed.
import { useState } from 'react'
import type { Run, RunSummary } from '../../../../src/contract/computer'
import { useComputerRun } from '../../lib/computer-queries'
import { isActive } from './labels'

/** The user asked for an empty screen to type a new task in. */
export const NEW_TASK = 'new'

interface ShownInput {
  opened: string | undefined
  activeRun: Run | undefined
  runs: RunSummary[]
  /** The list is being read, so it may not yet hold a run that was just started. */
  listStale: boolean
}

/** The run the user opened, else the active one, else the newest. Undefined shows the empty screen. */
export function shownRunId({ opened, activeRun, runs, listStale }: ShownInput): string | undefined {
  if (opened === NEW_TASK) return undefined
  const stillThere = !!opened && (listStale || opened === activeRun?.id || runs.some((run) => run.id === opened))
  return stillThere ? opened : activeRun?.id ?? runs[0]?.id
}

/** The run a screen reader is told about: the active one, also once it has ended, else the one on screen. */
export function useAnnouncedRun(activeRun: Run | undefined, shown: Run | undefined): Run | undefined {
  const [lastActive, setLastActive] = useState<string>()
  if (activeRun && activeRun.id !== lastActive) setLastActive(activeRun.id)
  const ended = useComputerRun(activeRun ? undefined : lastActive).data
  if (activeRun) return activeRun
  return lastActive ? ended : shown
}

/** The user's own choices; what they have not chosen follows the run's state. */
interface StepChoice {
  group?: boolean
  rows?: number[]
}

export interface StepView {
  groupOpen: boolean
  openRows: number[]
  setGroupOpen: (open: boolean) => void
  toggleRow: (n: number) => void
}

/** Untouched, an active run has its newest step with a picture open, and an ended run has none. */
function automaticRows({ state, steps }: Run): number[] {
  const newest = isActive(state) ? steps.findLast((step) => step.picture) : undefined
  return newest ? [newest.n] : []
}

/** Kept here rather than in the list, so that the choices survive looking at another run. */
export function useStepViews(): (run: Run) => StepView {
  const [choices, setChoices] = useState<Record<string, StepChoice>>({})
  return (run) => {
    const choice = choices[run.id] ?? {}
    const openRows = choice.rows ?? automaticRows(run)
    const choose = (next: StepChoice) => setChoices((all) => ({ ...all, [run.id]: { ...all[run.id], ...next } }))
    return {
      groupOpen: choice.group ?? run.state !== 'finished',
      openRows,
      setGroupOpen: (group) => choose({ group }),
      toggleRow: (n) => choose({ rows: openRows.includes(n) ? openRows.filter((open) => open !== n) : [...openRows, n] }),
    }
  }
}
