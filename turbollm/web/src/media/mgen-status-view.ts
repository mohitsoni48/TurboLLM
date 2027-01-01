// What the media status chip and panel show from the one status shape (MGEN-C-080, MGEN-C-112), the same rules as the
// daemon's media/domain/status-view.ts: the running stage, a whole percent and the queue length while the queue runs;
// reloading naming the model; ComfyUI rendering, with no percent and no queue length, during a gate-only hold; no chip
// when the phase is idle and the GPU is not held.
export type QueuePhase = 'idle' | 'running' | 'reloading'

export type GpuHoldReason = 'none' | 'queue' | 'gate_node' | 'both'

export interface MediaStatusParts {
  phase: QueuePhase
  gpuHold: GpuHoldReason
  stage: string | null
  percent: number | null
  queued: number
  model: string | null
}

export interface StatusChip {
  stage: string
  model: string | null
  percent: number | null
  queueLength: number | null
  name: string
}

export interface StatusPanel {
  runningJob: string
  model: string | null
  percent: number | null
  gpuHeld: boolean
}

export interface StatusView {
  chip: StatusChip | null
  panel: StatusPanel
}

/** A shown percent: rounded down to a whole number (MGEN-C-085). */
export function wholePercent(percent: number | null): number | null {
  return percent === null ? null : Math.min(100, Math.max(0, Math.floor(percent)))
}

export function statusView(status: MediaStatusParts): StatusView {
  const gpuHeld = status.gpuHold !== 'none'
  if (status.phase === 'idle') {
    if (!gpuHeld) return { chip: null, panel: { runningJob: 'mgen.status.idle', model: null, percent: null, gpuHeld } }
    const stage = 'mgen.status.comfyui_rendering'
    return {
      chip: { stage, model: null, percent: null, queueLength: null, name: 'mgen.status.chip_label_comfyui' },
      panel: { runningJob: stage, model: null, percent: null, gpuHeld },
    }
  }
  const isReloading = status.phase === 'reloading'
  const stage = isReloading ? 'mgen.stage.reloading' : (status.stage ?? 'mgen.stage.queued')
  const model = isReloading ? status.model : null
  const percent = isReloading ? null : wholePercent(status.percent)
  return {
    chip: { stage, model, percent, queueLength: status.queued, name: 'mgen.status.chip_label' },
    panel: { runningJob: stage, model, percent, gpuHeld },
  }
}
