// What a request held for the GPU reads while it waits (MGEN-C-031): waiting with the jobs left while the queue runs,
// reloading naming the model, ComfyUI rendering during a gate-only hold, and not held once nothing holds the GPU.

export type QueuePhase = 'idle' | 'running' | 'reloading'

export interface ModelWait {
  held: boolean
  reads: string | null
  count: number | null
  model: string | null
}

export const NOT_HELD: ModelWait = { held: false, reads: null, count: null, model: null }

export function modelWaitState(state: { phase: QueuePhase; gateNodeHolds: boolean; queued: number; model: string | null }): ModelWait {
  if (state.phase === 'running') return { held: true, reads: 'mgen.chat.waiting_for_media', count: state.queued, model: null }
  if (state.phase === 'reloading') return { held: true, reads: 'mgen.stage.reloading', count: null, model: state.model }
  if (state.gateNodeHolds) return { held: true, reads: 'mgen.status.comfyui_rendering', count: null, model: null }
  return NOT_HELD
}
