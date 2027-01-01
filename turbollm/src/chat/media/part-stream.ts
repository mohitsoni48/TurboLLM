// A generation part's job on the reply's turn stream (MGCH-C-022, MGCH-C-103): `job_progress` for each change of its
// job and one `part_done` as it ends, in the run's own sequence. JobFollower subscribes before the job is submitted and
// keeps what it hears, so the events of a job that runs at once are not lost between the submit and the follow.
import type { EmitSink } from '../emit-sink'
import type { ChatMediaPort, JobEvent, JobSnapshot } from './chat-media-port'
import type { PartMediaItem } from './domain/generation-part'
import { isEndedState } from './domain/generation-part'
import { mediaItemsOf } from './generation-parts-store'

/** How a part's job ended, as the stored part and the `part_done` frame carry it. */
export interface PartEnd {
  state: string
  mediaItems: PartMediaItem[]
  category: string | null
  reason: string | null
}

/** How many events of jobs not yet followed a follower keeps. */
const HEARD_CAP = 256

export class JobFollower {
  private readonly heard: JobEvent[] = []
  private readonly listeners = new Map<string, (event: JobEvent) => void>()
  private readonly unsubscribe: () => void

  constructor(private readonly port: ChatMediaPort) {
    this.unsubscribe = port.subscribe((event) => {
      if (event.name !== 'mgen.job') return
      const data = event.data as JobEvent
      const listener = this.listeners.get(String(data.id))
      if (listener) listener(data)
      else this.remember(data)
    })
  }

  /** Follows `jobId` to its end: `progress` for each event that is not its end; resolves with the end. `signal`
   *  cancels the job (Stop on a parked reply, MGCH-C-007.1); the follow still waits for its end. */
  follow(jobId: string, progress: (event: JobEvent) => void | Promise<void>, signal?: AbortSignal): Promise<PartEnd> {
    return new Promise<PartEnd>((resolve) => {
      const cancel = () => void this.port.cancel(jobId)
      const done = (end: PartEnd) => {
        this.listeners.delete(jobId)
        signal?.removeEventListener('abort', cancel)
        resolve(end)
      }
      const take = (event: JobEvent) => {
        if (isEndedState(event.state)) done(this.endOf(jobId, event))
        else void progress(event)
      }
      this.listeners.set(jobId, take)
      for (const event of this.heard.filter((e) => e.id === jobId)) take(event)
      const now = this.port.status(jobId)
      if (now && isEndedState(now.state) && this.listeners.has(jobId)) done(this.endOf(jobId, now))
      if (!this.listeners.has(jobId)) return
      if (signal?.aborted) cancel()
      else signal?.addEventListener('abort', cancel, { once: true })
    })
  }

  /** Keeps an event of a job nobody follows yet, the latest HEARD_CAP of them: a follow starts right after its submit. */
  private remember(event: JobEvent): void {
    this.heard.push(event)
    if (this.heard.length > HEARD_CAP) this.heard.shift()
  }

  close(): void {
    this.unsubscribe()
    this.listeners.clear()
  }

  private endOf(jobId: string, event: JobEvent | JobSnapshot): PartEnd {
    const snapshot = this.port.status(jobId)
    const record = snapshot?.record
    const end = (event.end ?? {}) as { media_ids?: string[]; category?: string; reason?: string }
    const mediaIds = snapshot?.media_ids ?? end.media_ids ?? []
    return {
      state: event.state,
      mediaItems: mediaItemsOf(this.port, mediaIds),
      category: record?.category ?? end.category ?? null,
      reason: record?.reason ?? end.reason ?? null,
    }
  }
}

/** The `job_progress` frame of a part's job event. */
export function progressFrame(partId: string, event: JobEvent): { event: string; data: Record<string, unknown> } {
  const { id, state, stage, step, total, percent } = event
  return { event: 'job_progress', data: { partId, jobId: id, state, stage, step, total, percent } }
}

/** The `part_done` frame of a part whose job ended. */
export function partDoneFrame(partId: string, jobId: string, end: PartEnd): { event: string; data: Record<string, unknown> } {
  const outcome = end.state === 'done' ? { mediaItems: end.mediaItems } : end.state === 'failed' ? { category: end.category, reason: end.reason } : {}
  return { event: 'part_done', data: { partId, jobId, state: end.state, ...outcome } }
}

/** Follows a part's job on `sink` until it ends; answers the end. */
export function streamPartJob(follower: JobFollower, sink: EmitSink, partId: string, jobId: string, signal?: AbortSignal): Promise<PartEnd> {
  return follower
    .follow(jobId, (event) => sink(progressFrame(partId, event)), signal)
    .then(async (end) => {
      await sink(partDoneFrame(partId, jobId, end))
      return end
    })
}
