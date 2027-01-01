// A reply waiting for the chat model while media generation has it swapped out (MGCH-C-050 to MGCH-C-052, MGCH-C-056,
// MGCH-W-001.2): the jobs left, or the reload naming the model, from the newer of the turn's `waiting` frame and the
// parent's model wait state (its events and a read every `value:mgch.wait.poll_s` seconds, with no time limit), and a
// notice for each job that failed meanwhile. Mounted only while the reply waits, so the reads stop once it starts.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { readModelWait } from '../../lib/mgch-api'
import { type JobFailure, mgchKeys } from '../../lib/mgch-stream'
import type { LiveWait } from '../../lib/live-generation'
import type { ModelWait } from './generation-types'
import { useMgchText } from './mgch-strings'
import { waitDisplay } from './wait-display'
import { latestWait, type WaitObservation } from './wait-latest'

/** value:mgch.wait.poll_s */
const WAIT_POLL_MS = 2_000

function frameObservation(wait: LiveWait): WaitObservation {
  return 'reloading' in wait
    ? { source: 'event', observedAt: wait.at, jobsLeft: 0, phase: 'reloading' }
    : { source: 'event', observedAt: wait.at, jobsLeft: wait.count, phase: 'running' }
}

function readObservation(wait: ModelWait, at: number): WaitObservation {
  return { source: 'poll', observedAt: at, jobsLeft: wait.count ?? 0, phase: !wait.held ? 'idle' : wait.reads === 'mgen.stage.reloading' ? 'reloading' : 'running' }
}

/** Reads the model wait state WAIT_POLL_MS after each answer (or failure), and at once when the tab shows again. */
function useModelWaitReads() {
  const read = useQuery({ queryKey: mgchKeys.modelWait, queryFn: ({ signal }) => readModelWait(signal), retry: false })
  const { refetch } = read
  const answeredAt = Math.max(read.dataUpdatedAt, read.errorUpdatedAt)
  useEffect(() => {
    if (!answeredAt) return
    const timer = setTimeout(() => void refetch(), Math.max(answeredAt + WAIT_POLL_MS - Date.now(), 0))
    return () => clearTimeout(timer)
  }, [answeredAt, refetch])
  useEffect(() => {
    // A tab shown again reads at once: its count may be stale by any number of jobs (MGCH-W-001.2).
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refetch()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [refetch])
  return read
}

export function WaitingNotice({ wait }: { wait: LiveWait }) {
  const t = useMgchText()
  const [since] = useState(() => Date.now())
  const read = useModelWaitReads()
  const failures = useQuery({ queryKey: mgchKeys.failures, queryFn: () => [] as JobFailure[], enabled: false }).data ?? []
  const observations = [frameObservation(wait), ...(read.data ? [readObservation(read.data, read.dataUpdatedAt)] : [])]
  const shown = latestWait(observations)
  const model = read.data?.model ?? ('model' in wait ? wait.model : '')
  const failedAhead = failures.filter((failure) => failure.at >= since)
  const display = waitDisplay({ waiting: shown.phase !== 'idle', phase: shown.phase, jobsLeft: shown.jobsLeft, model }, failedAhead.map((failure) => failure.reason))
  // One notice per failed job, in the same order: each keyed by its job.
  const notices = failedAhead.map((failure, i) => ({ id: `${failure.jobId}:${failure.at}`, notice: display.notices[i] }))
  return (
    <div data-testid="mgch.wait" className="mt-2 text-[13px]">
      {display.text && <p data-testid="mgch.wait.text" className="text-muted">{t(display.text.key, display.text.args)}</p>}
      {notices.map(({ id, notice }) => (
        <p key={id} data-testid="mgch.wait.notice" className="mt-1 text-err">{t(notice.key, notice.args)}</p>
      ))}
    </div>
  )
}
