// How each `mgen.*` event on the daemon's one event stream changes the media generation status the page shows
// (MGEN-C-080, MGEN-C-105, MGEN-W-002): the snapshot sent first on every open replaces it, so a tab that was
// disconnected or hidden catches up at once; the job, queue and availability events change their part of it.
import type { MediaGenerationStatus, MediaRunningJob } from '@contract/media-status'

type Data = Record<string, unknown>

/** Job states after which a job no longer runs. */
const ENDED_STATES = new Set(['done', 'failed', 'cancelled', 'interrupted'])

/** The status after one event; `undefined` (nothing known yet) stays so until a snapshot arrives. */
export function withMgenEvent(status: MediaGenerationStatus | undefined, event: string, data: unknown): MediaGenerationStatus | undefined {
  if (!data || typeof data !== 'object') return status
  const fields = data as Data
  if (event === 'mgen.snapshot') return snapshotStatus(fields) ?? status
  if (!status) return status
  if (event === 'mgen.job') return withJob(status, fields)
  if (event === 'mgen.queue') return withQueue(status, fields)
  if (event === 'mgen.availability') return withAvailability(status, fields)
  return status
}

function snapshotStatus(snapshot: Data): MediaGenerationStatus | null {
  const status = snapshot.status
  return status && typeof status === 'object' ? (status as MediaGenerationStatus) : null
}

function withJob(status: MediaGenerationStatus, job: Data): MediaGenerationStatus {
  const id = String(job.id ?? '')
  const state = String(job.state ?? '')
  if (job.end !== undefined || ENDED_STATES.has(state)) return status.running?.id === id ? { ...status, running: null } : status
  if (state === 'queued') return status
  return { ...status, running: runningOf(id, job) }
}

function runningOf(id: string, job: Data): MediaRunningJob {
  const numberOrNull = (value: unknown) => (typeof value === 'number' ? value : null)
  const model = typeof job.model === 'string' ? job.model : null
  return { id, stage: String(job.stage ?? job.state), model, step: numberOrNull(job.step), total: numberOrNull(job.total), percent: numberOrNull(job.percent) }
}

function withQueue(status: MediaGenerationStatus, queue: Data): MediaGenerationStatus {
  const next: MediaGenerationStatus = { ...status }
  if (typeof queue.phase === 'string') next.phase = queue.phase
  if ('hold_reason' in queue) next.hold_reason = (queue.hold_reason ?? null) as MediaGenerationStatus['hold_reason']
  if ('model' in queue) next.model = typeof queue.model === 'string' ? queue.model : null
  if (typeof queue.queued === 'number') {
    next.queued = queue.queued
    next.queue_length = queue.queued
  }
  if ('running' in queue) next.running = queue.running && typeof queue.running === 'object' ? runningOf(String((queue.running as Data).id), queue.running as Data) : null
  return next
}

function withAvailability(status: MediaGenerationStatus, availability: Data): MediaGenerationStatus {
  const state = typeof availability.state === 'string' ? availability.state : status.availability
  const modes = Array.isArray(availability.modes) ? availability.modes.filter((mode): mode is string => typeof mode === 'string') : status.modes
  const machine = typeof availability.machine === 'string' ? availability.machine : status.link?.machine
  const linkState = availability.linkState === 'unreachable' || state === 'forward_unreachable' ? 'unreachable' : 'reachable'
  return { ...status, availability: state, modes, link: machine ? { machine, state: linkState } : status.link }
}
