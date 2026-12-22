// The jobs the page follows and the ones it saw end (MGEN-W-002), as the status panel and the Settings > ComfyUI block
// list them. Written only by the event stream (mgen-stream.ts): the query never fetches, so a resync of every query
// leaves it as the events made it.
import { useQuery } from '@tanstack/react-query'
import { type FollowedJobs, NO_FOLLOWED_JOBS } from '../media/mgen-recent-jobs'
import { mgenKeys } from './mgen-stream'

export function useFollowedMediaJobs(): FollowedJobs {
  return (
    useQuery({
      queryKey: mgenKeys.followedJobs,
      queryFn: () => NO_FOLLOWED_JOBS,
      enabled: false,
    }).data ?? NO_FOLLOWED_JOBS
  )
}
