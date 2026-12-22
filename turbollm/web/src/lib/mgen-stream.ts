// The `mgen.*` events of the one event stream (GET /api/v1/events, live-events.ts) applied to the media generation
// status query, to the jobs the page follows (MGEN-C-105, MGEN-W-002) and to the chat's cards (mgch-stream.ts): kept
// apart from mgen-queries.ts, which imports live-events.ts.
import type { MediaGenerationStatus } from '@contract/media-status'
import type { QueryClient } from '@tanstack/react-query'
import { withMgenEvent } from '../media/mgen-events'
import { type FollowedJobs, NO_FOLLOWED_JOBS, withFollowedJobsEvent } from '../media/mgen-recent-jobs'
import { getMediaGenerationJob } from './mgen-api'
import { applyMgchEvent } from './mgch-stream'

export const mgenKeys = { status: ['mgen-status'] as const, followedJobs: ['mgen-followed-jobs'] as const }

/** Whether a message of the event stream is one of media generation's. */
export function isMgenEvent(event: string): boolean {
  return event.startsWith('mgen.')
}

/** Applies one `mgen.*` event of the event stream to the status query and the followed jobs. */
export function applyMgenEvent(qc: QueryClient, event: string, data: string): void {
  const parsed = parseData(data)
  if (parsed === undefined) return
  qc.setQueryData<MediaGenerationStatus>(mgenKeys.status, (status) => withMgenEvent(status, event, parsed))
  applyToFollowedJobs(qc, event, parsed)
  applyMgchEvent(qc, event, parsed)
}

function applyToFollowedJobs(qc: QueryClient, event: string, data: unknown): void {
  const { followed, vanished } = withFollowedJobsEvent(qc.getQueryData<FollowedJobs>(mgenKeys.followedJobs) ?? NO_FOLLOWED_JOBS, event, data)
  qc.setQueryData<FollowedJobs>(mgenKeys.followedJobs, followed)
  for (const jobId of vanished) void readEndedJob(qc, jobId)
}

/** A job that ended while the page was away: its status read, applied as its `mgen.job` event would have been. A read
 *  that fails leaves the job out of the recent jobs; the reason is logged. */
async function readEndedJob(qc: QueryClient, jobId: string): Promise<void> {
  try {
    applyToFollowedJobs(qc, 'mgen.job', await getMediaGenerationJob(jobId))
  } catch (error) {
    console.warn(`[mgen] the status of job ${jobId}, which ended while the page was away, could not be read`, error)
  }
}

function parseData(data: string): unknown {
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}
