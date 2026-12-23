import { useState } from 'react'
import type { ComputerOverview } from '../../../../src/contract/computer'
import { Button } from '../../components/ui/button'
import { clearBrowserData, startRun } from '../../lib/computer-api'
import { useComputerAction } from '../../lib/computer-queries'
import { ConfirmButton } from './ConfirmButton'
import { LIMITS_TEXT, noticeText } from './labels'

export function TaskBox({ overview }: { overview: ComputerOverview | undefined }) {
  const [task, setTask] = useState('')
  const start = useComputerAction(async (text: string) => {
    await startRun(text)
    setTask('')
  })
  const clear = useComputerAction(clearBrowserData)
  const active = !!overview?.activeRun
  const ready = !!overview?.startAvailable && !active && !!task.trim() && !start.isPending
  return (
    <section className="flex flex-col gap-2">
      {overview?.texts.map((text) => (
        <p key={text} data-testid={`computer-notice-${text}`} className="text-[13px] text-[color:var(--warn)]">
          {noticeText(text, overview.missingBrowser)}
        </p>
      ))}
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (ready) start.mutate(task.trim()) }}>
        <textarea data-testid="computer-task" aria-label="Task for the browser agent" placeholder="What should the browser agent do?"
          rows={3} value={task} onChange={(e) => setTask(e.target.value)}
          className="w-full rounded-md border border-border bg-bg px-3 py-2 text-[14px] text-ink" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="submit" data-testid="computer-start" disabled={!ready}>Start</Button>
          <ConfirmButton type="button" variant="ghost" size="sm" data-testid="computer-clear-browser-data" confirmId="computer-clear-confirm"
            disabled={active} question="Clear browser data?" detail="Sign-ins and everything else the Computer browser saved are removed."
            onConfirm={() => clear.mutate(undefined)}>
            Clear browser data
          </ConfirmButton>
        </div>
      </form>
      <p className="text-[12px] text-muted" data-testid="computer-limits">{LIMITS_TEXT}</p>
    </section>
  )
}
