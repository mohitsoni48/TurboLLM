// What a card's Retry and a reply's Regenerate submit (MGCH-C-034, MGCH-C-080, MGCH-C-104, MGCH-C-111): the same
// requested fields and input (an empty seed stays empty) under a new request key. Retry keeps the part's origin and
// replaces the part's job; Regenerate uses the new reply version. Neither resumes the model, except Regenerate of a
// model reply, which asks the model again and submits nothing itself.

export interface ResubmittedPart {
  forced: boolean
  requested: Record<string, unknown>
  /** The reply version the part belongs to. */
  origin: string
  requestKey: string
}

export interface Resubmission {
  submits: Record<string, unknown> | null
  origin: string
  callsModel: boolean
  newRequestKey: true
  replacesPartJob: boolean
}

export function resubmission(action: 'retry' | 'regenerate', part: ResubmittedPart, newVersion: string | null): Resubmission {
  if (action === 'retry') {
    return { submits: { ...part.requested }, origin: part.origin, callsModel: false, newRequestKey: true, replacesPartJob: true }
  }
  const origin = newVersion ?? part.origin
  if (!part.forced) return { submits: null, origin, callsModel: true, newRequestKey: true, replacesPartJob: false }
  return { submits: { ...part.requested }, origin, callsModel: false, newRequestKey: true, replacesPartJob: false }
}
