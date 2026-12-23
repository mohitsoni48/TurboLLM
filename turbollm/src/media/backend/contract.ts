// The backend contract (MGEN-C-001, MGEN-C-101): the only thing the queue knows of a backend. A backend renders one
// job it is handed, reports its stages, progress, previews, outputs or failure as ordered events, and can be told to
// interrupt or drop a job. ComfyUI, forwarding and the harness's test backend each implement it.
import type { Mode } from '../domain/values'

/** What the queue hands a backend: the job ID, mode and the resolved inputs (MGEN-C-101). */
export interface BackendJob {
  id: string
  mode: Mode
  resolved: Record<string, unknown>
}

export interface BackendInputs {
  image?: { bytes: Uint8Array; type: string } | null
}

/** The workflow the queue chose for a job: its name and version, recorded on the job (MGEN-C-013.4). */
export interface WorkflowRef {
  name: string
  version: string
}

export interface BackendOutput {
  /** A name the backend gave the file; the store never uses it (MGEN-C-108). */
  name: string
  declaredType: string
  open(): Promise<ReadableStream<Uint8Array>>
}

export type BackendEvent =
  | { jobId: string; type: 'stage'; stage: 'starting' | 'rendering' | 'saving' }
  | { jobId: string; type: 'progress'; step: number; total: number; nodesDone: number; nodesTotal: number }
  | { jobId: string; type: 'preview'; mime: string; data: Uint8Array }
  | { jobId: string; type: 'outputs'; outputs: BackendOutput[]; resolved?: Record<string, unknown> }
  | { jobId: string; type: 'failure'; detail: string; category?: string }

/** A backend could not be reached for a call: no connection, or no answer within its deadline. A job handed over
 *  this way fails `backend_unreachable` (CHEF-C-060, CHEF-C-062). */
export class BackendUnreachable extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'BackendUnreachable'
  }
}

/** A backend answered a call and refused it: reached, but not accepted. A job handed over this way fails
 *  `backend_failed` with the message, which names no request value (CHEF-C-061, CHEF-C-063). */
export class BackendRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackendRefused'
  }
}

export interface BackendAvailability {
  state: string
  machine?: string
}

export interface MediaBackend {
  readonly kind: string
  availability(): Promise<BackendAvailability>
  modes(): readonly Mode[]
  /** Whether a render on this backend needs the chat model's GPU memory. */
  sharesGpu(): boolean
  subscribe(listener: (event: BackendEvent) => void): () => void
  accept(job: BackendJob, inputs: BackendInputs, workflow: unknown): Promise<void>
  interrupt(jobId: string): Promise<void>
  remove(jobId: string): Promise<void>
  /** ComfyUI's node definition listing (`/object_info`) for workflow readiness (MGWF-C-103); absent for a backend
   *  that has none, whose workflows then read `not_checked` (SF-26). Null when the backend gave no usable listing. */
  nodeListing?(signal: AbortSignal): Promise<Record<string, unknown> | null>
  /** Starts a stopped backend when it can (MGEN-C-003); absent when it cannot be started. */
  start?(signal: AbortSignal): Promise<boolean>
  /** Releases sockets and timers at daemon stop. */
  close?(): void
}
