// The wire shapes of media-generation/nsfw-blur the fake daemons answer, as the seam plan names them
// (docs/dexter/media-generation-nsfw-blur-web-typescript-plan.md, section 5): the verdict extension fields of the media
// record (MGNB-C-102), the `nsfw` block of the media generation status and the `mgnb.state` event (MGNB-C-105,
// MGNB-C-106), and the `media.verdict` notice. The implementer binds the contract types to these.

export type NsfwVerdict = 'pending' | 'safe' | 'flagged' | 'unchecked'

export type NsfwUncheckedReason = 'classifier_unavailable' | 'undecodable' | 'timeout'

/** The four extension fields every media read and list answers. `nsfw_reason` is `""` when there is none. */
export interface NsfwRecordFields {
  nsfw_verdict: NsfwVerdict
  nsfw_reason: NsfwUncheckedReason | ''
  nsfw_classifier_version: string | null
  nsfw_judged_at: number | null
}

export type ClassifierStateName = 'off' | 'checking' | 'ready' | 'unavailable' | 'unreachable'

/** The classifier part of the status: on a forwarding device `machine` names the media host and `forwarded` is true. */
export interface ClassifierStatusWire {
  state: ClassifierStateName
  /** Pending wanted items while `checking`, else null. */
  count: number | null
  machine: string | null
  forwarded: boolean
}

/** `status.nsfw` of the media generation status and the body of `mgnb.state`. */
export interface NsfwStatusWire {
  blur: boolean
  classifier: ClassifierStatusWire
}

/** The body of `media.verdict`: the item ID, verdict and reason only. */
export interface VerdictNotice {
  id: string
  verdict: NsfwVerdict
  reason: NsfwUncheckedReason | ''
}

/** A fresh install's status: blur off (value:mgnb.setting.default), so judging is not wanted. */
export const NSFW_OFF: NsfwStatusWire = { blur: false, classifier: { state: 'off', count: null, machine: null, forwarded: false } }

/** Blur on with a working classifier and nothing left to judge. */
export const NSFW_ON: NsfwStatusWire = { blur: true, classifier: { state: 'ready', count: null, machine: null, forwarded: false } }

/** The status block a media host publishes after its own setting changes to `blur` (its classifier working). */
export function hostNsfw(blur: boolean): NsfwStatusWire {
  return blur ? structuredClone(NSFW_ON) : structuredClone(NSFW_OFF)
}
