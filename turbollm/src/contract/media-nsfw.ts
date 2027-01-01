// The wire contract of media-generation/nsfw-blur (docs/dexter/media-generation-nsfw-blur-web-typescript-plan.md,
// section 5): the verdict fields every media read and listing carries (MGNB-C-102), the `media.verdict` notice, and
// the `nsfw` block of the media generation status that `mgnb.state` also carries (MGNB-C-105, MGNB-C-106). Types only.
//
// Routes: the setting is `mediaGeneration.blurNsfw` of the existing settings read and write (config write needed);
// `POST /api/link/v1/media-generation/nsfw/judge { items?, wanted }` → 202 `{ accepted }` is a forwarding device's judge
// lease on its media host's Turbo Link façade.

export type NsfwVerdict = 'pending' | 'safe' | 'flagged' | 'unchecked'

export type NsfwUncheckedReason = 'classifier_unavailable' | 'undecodable' | 'timeout'

/** The four fields of a media record; `nsfw_reason` is `""` when there is none. */
export interface NsfwRecordFields {
  nsfw_verdict: NsfwVerdict
  nsfw_reason: NsfwUncheckedReason | ''
  nsfw_classifier_version: string | null
  nsfw_judged_at: number | null
}

/** The body of `media.verdict`: the item ID, verdict and reason only. */
export interface NsfwVerdictNotice {
  id: string
  verdict: NsfwVerdict
  reason: NsfwUncheckedReason | ''
}
