// One blur wrapper's state (MGNB-C-103, MGNB-C-108; SF-8): the setting from the media status, the item's verdict, and
// this tab's reveal set. Until the setting is known, an item that is not known to be safe is withheld: its pixels are
// not shown, and neither is an overlay.
import type { NsfwVerdict } from '@contract/media-nsfw'
import { useMediaGenerationStatus } from '../../lib/mgen-queries'
import { type BlurDecision, blurDecision } from './blur-decision'
import { useRevealSet } from './reveal-set'

export type BlurSurface = 'card' | 'tile' | 'viewer' | 'composer_input' | 'preview'

export interface BlurTarget {
  surface: BlurSurface
  mediaId?: string
  jobId?: string | null
  /** The item's verdict; undefined while its record is not read yet. */
  verdict?: NsfwVerdict
  media: 'image' | 'video'
}

export interface BlurState {
  decision: BlurDecision
  /** Nothing of the item may be shown yet: the setting or the verdict is not known, and it may need blurring. */
  withheld: boolean
  reveal(): void
  hide(): void
}

/** "Blur NSFW results" from the media status: null until the status is read (a daemon before this feature: off). */
export function useBlurSetting(): boolean | null {
  const status = useMediaGenerationStatus().data
  if (!status) return null
  return status.nsfw?.blur === true
}

export function useBlur(target: BlurTarget): BlurState {
  const setting = useBlurSetting()
  const reveals = useRevealSet()
  const jobId = target.jobId ?? null
  const preview = target.surface === 'preview'
  const decision = blurDecision({
    surface: preview ? 'preview' : 'item',
    setting: setting === true,
    verdict: target.verdict,
    media: target.media,
    itemRevealed: target.mediaId !== undefined && reveals.items.has(target.mediaId),
    jobRevealed: jobId !== null && reveals.jobs.has(jobId),
  })
  const verdictUnknown = !preview && target.verdict === undefined && setting !== false
  const withheld = (setting === null && (preview || target.verdict !== 'safe')) || verdictUnknown
  return {
    decision: withheld ? { blurred: false, overlay: null, offers: [], plays: false } : decision,
    withheld,
    reveal: () => {
      if (preview && jobId !== null) reveals.revealJob(jobId)
      else if (!preview && target.mediaId !== undefined) reveals.revealItem(target.mediaId)
    },
    hide: () => reveals.hide(target.mediaId ?? null, jobId),
  }
}
