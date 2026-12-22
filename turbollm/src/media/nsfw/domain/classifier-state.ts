// The classifier state a media host shows (MGNB-C-105, MGNB-C-012, vector mgnb_classifier_state): off while judging is
// not wanted, unavailable when the install check or a load failed (whatever is left, SF-9), checking with the count of
// pending wanted items while any is left, else ready. A forwarding device shows its media host's state, naming it, or
// unreachable while the link is down (MGNB-C-106).

export type ClassifierStateName = 'off' | 'checking' | 'ready' | 'unavailable' | 'unreachable'

export interface ClassifierStatus {
  state: ClassifierStateName
  /** Pending wanted items while `checking`, else null. */
  count: number | null
  /** The media host's machine on a forwarding device, else null. */
  machine: string | null
  forwarded: boolean
}

/** `status.nsfw` and the body of `mgnb.state`. */
export interface NsfwStatus {
  blur: boolean
  classifier: ClassifierStatus
}

export function hostClassifierState(input: { wanted: boolean; available: boolean; pending: number }): ClassifierStatus {
  const local = { machine: null, forwarded: false }
  if (!input.wanted) return { state: 'off', count: null, ...local }
  if (!input.available) return { state: 'unavailable', count: null, ...local }
  if (input.pending > 0) return { state: 'checking', count: input.pending, ...local }
  return { state: 'ready', count: null, ...local }
}

/** The host's state as a forwarding device shows it: named, or unreachable while the link is down. */
export function forwardedClassifierState(machine: string | null, host: Pick<ClassifierStatus, 'state' | 'count'> | null): ClassifierStatus {
  if (!host) return { state: 'unreachable', count: null, machine, forwarded: true }
  return { state: host.state, count: host.state === 'checking' ? host.count : null, machine, forwarded: true }
}

export function sameStatus(a: NsfwStatus, b: NsfwStatus): boolean {
  const x = a.classifier
  const y = b.classifier
  return a.blur === b.blur && x.state === y.state && x.count === y.count && x.machine === y.machine && x.forwarded === y.forwarded
}
