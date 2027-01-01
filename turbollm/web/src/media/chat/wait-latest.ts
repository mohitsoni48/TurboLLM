// Between the event stream and the model wait poll, the newest observation is what a waiting reply shows (MGCH-C-051).

export interface WaitObservation {
  source: 'event' | 'poll'
  /** When it was observed, on any one increasing clock. */
  observedAt: number
  jobsLeft: number
  phase: 'idle' | 'running' | 'reloading'
}

export function latestWait(observations: readonly WaitObservation[]): { jobsLeft: number; phase: WaitObservation['phase'] } {
  let newest: WaitObservation | null = null
  for (const observation of observations) {
    if (!newest || observation.observedAt >= newest.observedAt) newest = observation
  }
  return { jobsLeft: newest?.jobsLeft ?? 0, phase: newest?.phase ?? 'idle' }
}
