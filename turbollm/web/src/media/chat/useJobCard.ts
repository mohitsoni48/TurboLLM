// A card's view of its job (MGCH-C-104): the parent's status read on mount and on every event stream (re)open, then
// the `mgen.job` events in order (lib/mgch-stream.ts), with a read every `value:mgch.card.poll_s` seconds while the
// event stream is down; the latest preview; Cancel once per press; Retry onto a new job.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { toast } from '../../components/ui/sonner'
import { liveEventsConnected } from '../../lib/live-events'
import { cancelJob, readJob, retryPart } from '../../lib/mgch-api'
import { type JobPreview, mgchKeys } from '../../lib/mgch-stream'
import { isEndState } from './announcements'
import { type JobEntry, withSnapshot } from './job-entry'

/** value:mgch.card.poll_s */
const CARD_POLL_MS = 2_000

export interface PartRef {
  convId: string
  messageId: string
  partId: string
}

export interface JobCard {
  /** The job the card follows now: the part's, or the one its Retry started. */
  jobId: string | null
  entry: JobEntry | undefined
  preview: JobPreview | null
  cancel: () => void
  cancelling: boolean
  retry: () => void
  retrying: boolean
}

export function useJobCard(part: PartRef, partJobId: string | null): JobCard {
  const qc = useQueryClient()
  const [retried, setRetried] = useState<{ from: string | null; to: string } | null>(null)
  // A Retry's job until the stored part names it (or names another).
  const jobId = retried && retried.from === partJobId ? retried.to : partJobId

  const job = useQuery({
    queryKey: mgchKeys.job(jobId ?? ''),
    queryFn: async ({ signal }) => withSnapshot(qc.getQueryData<JobEntry>(mgchKeys.job(jobId ?? '')), await readJob(jobId ?? '', signal), 'read'),
    enabled: jobId !== null,
    retry: false,
    refetchInterval: (query) => {
      const ended = query.state.data && isEndState(query.state.data.snapshot.state)
      return ended || liveEventsConnected() ? false : CARD_POLL_MS
    },
  })
  const preview = useQuery({
    queryKey: mgchKeys.preview(jobId ?? ''),
    queryFn: () => qc.getQueryData<JobPreview | null>(mgchKeys.preview(jobId ?? '')) ?? null,
    enabled: false,
  })

  // Set at the press, before the re-render that disables the button: a second press in between sends nothing.
  const cancelSent = useRef(false)
  const cancelMutation = useMutation({
    mutationFn: (id: string) => cancelJob(id),
    onSettled: () => {
      cancelSent.current = false
      return qc.invalidateQueries({ queryKey: mgchKeys.job(jobId ?? '') })
    },
    onError: (error) => toast.error(error.message),
  })
  const retryMutation = useMutation({
    mutationFn: () => retryPart(part.convId, part.messageId, part.partId),
    onSuccess: ({ jobId: next }) => {
      setRetried({ from: partJobId, to: next })
      void qc.invalidateQueries({ queryKey: ['conversation', part.convId] })
    },
    onError: (error) => toast.error(error.message),
  })

  const ended = !!job.data && isEndState(job.data.snapshot.state)
  return {
    jobId,
    entry: job.data,
    preview: ended ? null : (preview.data ?? null),
    cancel: () => {
      if (!jobId || cancelSent.current) return
      cancelSent.current = true
      cancelMutation.mutate(jobId)
    },
    cancelling: cancelMutation.isPending,
    retry: () => {
      if (!retryMutation.isPending) retryMutation.mutate()
    },
    retrying: retryMutation.isPending,
  }
}
