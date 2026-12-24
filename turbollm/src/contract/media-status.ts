// The media generation status shape (MGEN-C-080, MGEN-C-112): `GET /api/v1/media-generation/status`, the `status` of
// the `mgen.snapshot` event and `/api/v1/status.mediaGeneration`. The header chip, the status panel and the
// Settings > ComfyUI status block all render from it and the `mgen.*` events, so they never disagree. Types only.

/** The job the queue runs now, as the status shows it. */
export type MediaRunningJob = {
  id: string
  /** The job's stage: a job state name (`freeing_gpu`, `rendering`, `saving`, ...) or a stage of its own
   *  (`starting_backend`, `reconnecting`). */
  stage: string
  /** The chat model the job unloads, while its stage is `freeing_gpu`; else null (MGEN-C-030.6). */
  model: string | null
  step: number | null
  total: number | null
  /** 0 to 100, fractional; shown rounded down (MGEN-C-085). */
  percent: number | null
}

export type MediaStorageTally = { count: number; bytes: number }

export type MediaStorageSummary = { total: MediaStorageTally; image: MediaStorageTally; video: MediaStorageTally }

/** Who holds the GPU for media generation: the queue, the ComfyUI gate node, both, or no one. */
export type MediaHoldReason = 'queue' | 'gate_node' | 'both' | null

export type MediaGenerationStatus = {
  /** The availability state (`ready`, `starting`, `not_configured`, `forward_unreachable`, ...). */
  availability: string
  /** The modes the backend serves; empty unless ready. */
  modes: string[]
  /** The backend selected in Settings > Media generation (`comfyui` or `forward`). */
  backend: string
  /** The backends the daemon's platform offers (MGEN-C-009, MGEN-W-001.2): `comfyui` on a desktop daemon, `forward` on
   *  the Android app's. One is shown as a read-only line, more as a choice. Absent from an older daemon. */
  offered?: string[]
  /** The queue phase: `idle`, `running` or `reloading`. */
  phase: string
  hold_reason: MediaHoldReason
  /** Jobs waiting behind the running one. `queued` is the same number, under the queue snapshot's name. */
  queue_length: number
  queued: number
  /** The running job, or null when none runs or the reader may not see it. */
  running: MediaRunningJob | null
  /** The chat model the queue swapped out, while the phase is reloading. */
  model: string | null
  /** The storage summary the reader may see; null while a forwarding device's media host has not answered. */
  storage: MediaStorageSummary | null
  /** The media host, on a forwarding device. */
  link: { machine: string; state: 'reachable' | 'unreachable' } | null
  /** media-generation/nsfw-blur (MGNB-C-105, MGNB-C-106): this daemon's "Blur NSFW results" and the on-device
   *  classifier's state; on a forwarding device the media host's state, naming it. */
  nsfw: MediaNsfwStatus
}

export type MediaClassifierState = 'off' | 'checking' | 'ready' | 'unavailable' | 'unreachable'

export type MediaNsfwStatus = {
  blur: boolean
  classifier: {
    state: MediaClassifierState
    /** Pending items left to judge while `checking`, else null. */
    count: number | null
    /** The media host's machine on a forwarding device, else null. */
    machine: string | null
    forwarded: boolean
  }
}
