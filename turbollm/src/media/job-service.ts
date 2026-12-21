// Jobs as the routes and the event channel reach them (MGEN-C-002-013, MGEN-C-041, MGEN-C-043, MGEN-C-105): the
// local queue on a media host, or the media host's queue through a Turbo Link on a forwarding device (MGEN-C-005).
// Both answer with the same shapes, so a consumer cannot tell which one serves it.
import type { MediaCredential } from './domain/access'
import type { FieldFailure } from './domain/submission'
import type { JobRequest } from './queue/submission-intake'

export interface AvailabilityView {
  state: string
  modes: string[]
  machine?: string
  /** The setup action that fixes the state, when there is one in Settings (MGEN-C-006.1). */
  action?: string
}

export type SubmitOutcome =
  | { ok: true; id: string; state: string; jobs_ahead: number }
  | { ok: false; category: string; machine?: string; fields?: FieldFailure[] }

export interface JobService {
  /** The backend's availability; a change from the last one read is sent to subscribers (MGEN-C-004.2). */
  availability(): Promise<AvailabilityView>
  submit(request: JobRequest, credential: string): Promise<SubmitOutcome>
  /** The job's snapshot, or null when it does not exist or the viewer may not see it. */
  status(id: string, viewer: MediaCredential): Record<string, unknown> | null
  /** Cancels a job the viewer may see; answers its state afterwards, or null for not found. */
  cancel(id: string, viewer: MediaCredential): Promise<string | null>
  /** The latest preview frame of a live job the viewer may see. */
  preview(id: string, viewer: MediaCredential): { mime: string; bytes: Uint8Array } | null
  queueSnapshot(viewer: MediaCredential): Record<string, unknown>
  /** What a subscriber receives first (MGEN-C-041.2, MGEN-C-105). */
  snapshot(viewer: MediaCredential): Promise<Record<string, unknown>>
}
