// The Video object's status, progress and error from the parent job's state (MGAP-C-041, MGAP-C-105). Progress never
// goes back: the caller keeps the last value sent per video and hands it in as `previousProgress`.
import { apiString } from '../api-strings'

export interface VideoStatusRead {
  state: string
  percent: number | null
  failure?: { category: string; reason: string }
}

export interface VideoStatusView {
  status: 'queued' | 'in_progress' | 'completed' | 'failed'
  progress: number
  error: { code: string; message: string } | null
  has_completed_at: boolean
}

const IN_PROGRESS = new Set(['starting', 'freeing_gpu', 'rendering', 'saving'])

function failure(read: VideoStatusRead): { code: string; message: string } {
  if (read.state === 'interrupted') return { code: 'interrupted', message: apiString('mgen.state.interrupted') }
  if (read.state === 'cancelled') return { code: 'cancelled', message: apiString('mgap.error.cancelled') }
  return { code: read.failure?.category ?? 'backend_failed', message: read.failure?.reason ?? '' }
}

/** The Video status of one read of the job. */
export function videoStatus(read: VideoStatusRead, previousProgress: number): VideoStatusView {
  const floor = Math.max(0, previousProgress)
  if (read.state === 'queued') return { status: 'queued', progress: floor, error: null, has_completed_at: false }
  if (read.state === 'done') return { status: 'completed', progress: 100, error: null, has_completed_at: true }
  if (IN_PROGRESS.has(read.state)) {
    const now = Math.floor(Math.min(100, Math.max(0, read.percent ?? 0)))
    return { status: 'in_progress', progress: Math.max(floor, now), error: null, has_completed_at: false }
  }
  return { status: 'failed', progress: floor, error: failure(read), has_completed_at: false }
}
