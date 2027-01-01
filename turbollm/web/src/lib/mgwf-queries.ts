// The workflow capabilities as the page knows them (MGWF-C-060): one query read from the daemon, then replaced whole
// by each `mgwf.capabilities` event of the one event stream, so the Workflows section and media-generation/chat's
// generation panel show the same read at the same moment without polling while the stream is open.
import type { WorkflowCapabilities } from '@contract/media-workflows'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { pollWhileLive } from './live-events'
import { getWorkflowCapabilities } from './mgwf-api'
import { type DownloadsByMode, mgwfKeys } from './mgwf-stream'

/** The safety-net poll while the event stream is down; the events carry every change while it is open. */
const CAPABILITIES_POLL_MS = 15_000

export function useWorkflowCapabilities(): UseQueryResult<WorkflowCapabilities> {
  return useQuery({
    queryKey: mgwfKeys.capabilities,
    queryFn: ({ signal }) => getWorkflowCapabilities(signal),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: () => pollWhileLive(CAPABILITIES_POLL_MS),
  })
}

/** The latest download progress per mode, from the `mgwf.download` events only. */
export function useWorkflowDownloads(): UseQueryResult<DownloadsByMode> {
  return useQuery({ queryKey: mgwfKeys.downloads, queryFn: () => ({}) as DownloadsByMode, staleTime: Number.POSITIVE_INFINITY })
}
