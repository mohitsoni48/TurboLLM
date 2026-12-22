// The media generation status as the page knows it (MGEN-C-080, MGEN-C-112): one query, read from the daemon, then
// changed in place by each `mgen.*` event of the one event stream, so the header chip, the status panel and the
// Settings > ComfyUI block show the same thing at the same moment. A credential without `media:generate` is refused
// the read and hears no events, so it shows nothing (MGEN-W-004.2).
import type { MediaGenerationStatus } from '@contract/media-status'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { type FollowedJobs, NO_FOLLOWED_JOBS } from '../media/mgen-recent-jobs'
import { pollWhileLive } from './live-events'
import { getMediaGenerationStatus } from './mgen-api'
import { mgenKeys } from './mgen-stream'

/** The safety-net poll while the event stream is down; the events carry every change while it is open. */
const STATUS_POLL_MS = 10_000

export function useMediaGenerationStatus(): UseQueryResult<MediaGenerationStatus> {
  return useQuery({
    queryKey: mgenKeys.status,
    queryFn: ({ signal }) => getMediaGenerationStatus(signal),
    retry: false,
    refetchInterval: () => pollWhileLive(STATUS_POLL_MS),
  })
}

/** The jobs the page follows and the ones it saw end (MGEN-W-002), written only by the event stream (mgen-stream.ts):
 *  the query never fetches, so a resync of every query leaves it as the events made it. */
export function useFollowedMediaJobs(): FollowedJobs {
  return (
    useQuery({
      queryKey: mgenKeys.followedJobs,
      queryFn: () => NO_FOLLOWED_JOBS,
      enabled: false,
    }).data ?? NO_FOLLOWED_JOBS
  )
}
