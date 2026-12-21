// Job states and the transition table (MGEN-C-013, MGEN-C-102). One owner applies events in order; end states absorb
// every later event, and cancel on an ended job answers the actual state.

export const JOB_STATES = [
  'queued',
  'starting',
  'freeing_gpu',
  'rendering',
  'saving',
  'done',
  'failed',
  'cancelled',
  'interrupted',
] as const
export type JobState = (typeof JOB_STATES)[number]

export const END_STATES: readonly JobState[] = ['done', 'failed', 'cancelled', 'interrupted']

export type JobEvent =
  | 'start'
  | 'free_gpu'
  | 'render'
  | 'save'
  | 'done'
  | 'fail'
  | 'cancel'
  | 'interrupt'
  | 'backend_progress'
  | 'backend_output'

export interface JobStep {
  state: JobState
  changed: boolean
  /** True when this step must interrupt the backend render (a cancel of a started job). */
  interruptBackend: boolean
}

export function isEnded(state: JobState): boolean {
  return END_STATES.includes(state)
}

const FORWARD: Partial<Record<JobEvent, { from: readonly JobState[]; to: JobState }>> = {
  start: { from: ['queued'], to: 'starting' },
  free_gpu: { from: ['starting'], to: 'freeing_gpu' },
  render: { from: ['starting', 'freeing_gpu'], to: 'rendering' },
  save: { from: ['rendering'], to: 'saving' },
  done: { from: ['saving'], to: 'done' },
  fail: { from: ['queued', 'starting', 'freeing_gpu', 'rendering', 'saving'], to: 'failed' },
  interrupt: { from: ['queued', 'starting', 'freeing_gpu', 'rendering', 'saving'], to: 'interrupted' },
}

/** The state after `event`, whether it changed, and whether the backend must be interrupted. */
export function applyJobEvent(state: JobState, event: JobEvent): JobStep {
  const unchanged: JobStep = { state, changed: false, interruptBackend: false }
  if (isEnded(state)) return unchanged
  if (event === 'cancel') return { state: 'cancelled', changed: true, interruptBackend: state !== 'queued' }
  const rule = FORWARD[event]
  if (!rule || !rule.from.includes(state)) return unchanged
  return { state: rule.to, changed: true, interruptBackend: false }
}
