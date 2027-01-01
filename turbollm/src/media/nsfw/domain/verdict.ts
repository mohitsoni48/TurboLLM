// The verdict an item carries (MGNB-C-102): `pending` until judged, then one final verdict that never changes. The
// four record fields are stored with the media item and answered by every media read and list.

export type FinalVerdict = 'safe' | 'flagged' | 'unchecked'

export type Verdict = 'pending' | FinalVerdict

/** Why an item could not be judged. */
export type UncheckedReason = 'classifier_unavailable' | 'undecodable' | 'timeout'

/** The verdict fields of one media item record. */
export interface StoredVerdict {
  verdict: Verdict
  reason: UncheckedReason | null
  classifierVersion: string | null
  judgedAt: number | null
}

/** A final verdict as the judge worker writes it. */
export interface JudgedVerdict {
  verdict: FinalVerdict
  reason: UncheckedReason | null
  classifierVersion: string | null
  judgedAt: number
}

export const PENDING: StoredVerdict = { verdict: 'pending', reason: null, classifierVersion: null, judgedAt: null }

/** The body of `media.verdict`: the item ID, verdict and reason only (`""` when there is none). */
export function verdictNotice(id: string, verdict: Pick<StoredVerdict, 'verdict' | 'reason'>): Record<string, unknown> {
  return { id, verdict: verdict.verdict, reason: verdict.reason ?? '' }
}

/** The four extension fields of a media record as the API answers them. */
export function verdictFields(verdict: StoredVerdict): Record<string, unknown> {
  return {
    nsfw_verdict: verdict.verdict,
    nsfw_reason: verdict.reason ?? '',
    nsfw_classifier_version: verdict.classifierVersion,
    nsfw_judged_at: verdict.judgedAt,
  }
}

const VERDICTS: readonly string[] = ['pending', 'safe', 'flagged', 'unchecked']
const REASONS: readonly string[] = ['classifier_unavailable', 'undecodable', 'timeout']

/** The verdict of a stored row, or of a record another machine answered (a forwarding device's copy of its host's
 *  record): both name the fields as the API does. */
export function verdictFromFields(fields: Record<string, unknown>): StoredVerdict {
  const verdict = VERDICTS.includes(String(fields.nsfw_verdict)) ? (fields.nsfw_verdict as Verdict) : 'pending'
  if (verdict === 'pending') return PENDING
  return {
    verdict,
    reason: REASONS.includes(String(fields.nsfw_reason)) ? (fields.nsfw_reason as UncheckedReason) : null,
    classifierVersion: typeof fields.nsfw_classifier_version === 'string' ? fields.nsfw_classifier_version : null,
    judgedAt: typeof fields.nsfw_judged_at === 'number' ? fields.nsfw_judged_at : null,
  }
}
