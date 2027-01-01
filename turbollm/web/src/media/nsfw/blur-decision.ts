// The client's blur decision (MGNB-C-103, MGNB-C-108; vector mgnb_blur_decision): an item is blurred exactly when the
// setting is on, its verdict is not safe and neither it nor its job is revealed on this client; a preview frame is
// blurred as a whole while the setting is on unless its job is revealed. Every blur wrapper renders from this.
import type { NsfwVerdict } from '@contract/media-nsfw'

export interface BlurInput {
  surface: 'item' | 'preview'
  setting: boolean
  verdict?: NsfwVerdict
  media?: 'image' | 'video'
  itemRevealed: boolean
  jobRevealed: boolean
}

export interface BlurDecision {
  blurred: boolean
  /** The overlay's string key while blurred, else null. */
  overlay: string | null
  /** The control offered: Show while blurred, Hide again while revealed, nothing otherwise. */
  offers: string[]
  /** A video may play (and offers its play control): it is not blurred. */
  plays: boolean
}

const REVEAL = 'mgnb.action.reveal'
const HIDE = 'mgnb.action.hide'

export function blurDecision(input: BlurInput): BlurDecision {
  if (input.surface === 'preview') {
    const blurred = input.setting && !input.jobRevealed
    return { blurred, overlay: blurred ? 'mgnb.overlay.preview' : null, offers: blurred ? [REVEAL] : [], plays: false }
  }
  const hideable = input.setting && input.verdict !== 'safe'
  const revealed = input.itemRevealed || input.jobRevealed
  const blurred = hideable && !revealed
  const video = input.media === 'video'
  if (blurred) return { blurred, overlay: `mgnb.overlay.${input.verdict ?? 'pending'}`, offers: [REVEAL], plays: false }
  return { blurred, overlay: null, offers: hideable ? [HIDE] : [], plays: video }
}
