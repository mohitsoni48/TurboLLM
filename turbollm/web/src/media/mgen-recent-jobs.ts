// The jobs the page follows and the ones it saw end (MGEN-W-002, MGEN-C-105): a tab that was disconnected or hidden
// shows a job that ended meanwhile with its result. The snapshot sent on every stream open lists every live job the
// reader may see; a job the page followed that the snapshot no longer lists ended while the page was away, and is read
// once (`vanished`) so its result can be shown. Ended jobs the snapshot or a job event carry are kept as recent jobs.

type Data = Record<string, unknown>

export type EndedJobState = 'done' | 'failed' | 'cancelled' | 'interrupted'

export interface RecentJob {
  id: string
  state: EndedJobState
  mediaIds: string[]
  /** The failure reason of a failed job, otherwise null. */
  reason: string | null
}

export interface FollowedJobs {
  /** IDs of the jobs not yet ended the page knows of. */
  live: string[]
  /** Ended jobs, the latest first. */
  recent: RecentJob[]
}

export interface FollowedJobsChange {
  followed: FollowedJobs
  /** Jobs the page followed that the snapshot no longer lists: each ended while the page was away. */
  vanished: string[]
}

/** How many ended jobs the status surfaces list (SPEC-FEEDBACK SF-15). */
export const RECENT_JOBS_SHOWN = 5

export const NO_FOLLOWED_JOBS: FollowedJobs = { live: [], recent: [] }

const ENDED_STATES: ReadonlySet<string> = new Set<EndedJobState>(['done', 'failed', 'cancelled', 'interrupted'])

/** The followed jobs after one `mgen.*` event. */
export function withFollowedJobsEvent(followed: FollowedJobs, event: string, data: unknown): FollowedJobsChange {
  if (!data || typeof data !== 'object') return { followed, vanished: [] }
  if (event === 'mgen.snapshot') return fromSnapshot(followed, snapshotJobs(data as Data))
  if (event === 'mgen.job') return { followed: withJob(followed, data as Data), vanished: [] }
  return { followed, vanished: [] }
}

function fromSnapshot(followed: FollowedJobs, jobs: Data[]): FollowedJobsChange {
  const listed = new Set(jobs.map((job) => String(job.id ?? '')))
  const vanished = followed.live.filter((id) => !listed.has(id))
  const next = jobs.reduce<FollowedJobs>((jobsSoFar, job) => withJob(jobsSoFar, job), { live: [], recent: followed.recent })
  return { followed: next, vanished }
}

/** The jobs of a snapshot: at its top level, or in its queue snapshot (the daemon's `mgen.snapshot` shape). */
function snapshotJobs(snapshot: Data): Data[] {
  const queue = snapshot.queue && typeof snapshot.queue === 'object' ? (snapshot.queue as Data) : {}
  const jobs = Array.isArray(snapshot.jobs) ? snapshot.jobs : Array.isArray(queue.jobs) ? queue.jobs : []
  return jobs.filter((job): job is Data => !!job && typeof job === 'object' && typeof (job as Data).id === 'string')
}

function withJob(followed: FollowedJobs, job: Data): FollowedJobs {
  const id = String(job.id ?? '')
  if (!id) return followed
  const live = followed.live.filter((liveId) => liveId !== id)
  const ended = endedJob(id, job)
  if (!ended) return { live: [...live, id], recent: followed.recent }
  const recent = [ended, ...followed.recent.filter((job) => job.id !== id)].slice(0, RECENT_JOBS_SHOWN)
  return { live, recent }
}

function endedJob(id: string, job: Data): RecentJob | null {
  const state = String(job.state ?? '')
  if (!ENDED_STATES.has(state)) return null
  const end = job.end && typeof job.end === 'object' ? (job.end as Data) : {}
  const mediaIds = Array.isArray(end.media_ids) ? end.media_ids : Array.isArray(job.media_ids) ? job.media_ids : []
  const reason = typeof end.reason === 'string' ? end.reason : null
  return {
    id,
    state: state as EndedJobState,
    mediaIds: mediaIds.filter((mediaId): mediaId is string => typeof mediaId === 'string'),
    reason: state === 'failed' ? reason : null,
  }
}
