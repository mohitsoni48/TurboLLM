// The frame a done image or video result is shown in (MGCH-C-093, MGCH-C-104): the media's own width to height ratio,
// scaled down, never up, to `value:mgch.result.max_height_px`; the chat column's bound is applied in CSS, so the frame
// is the shown media's size and nothing fills around it.

/** `value:mgch.result.max_height_px`: the tallest a result is shown, in CSS pixels. */
export const MGCH_RESULT_MAX_HEIGHT_PX = 512

/** The space between a generation card's outer edge and its content: GenerationCard's `px-3` (12 px) and its 1 px
 *  border. A result frame may reach over it, as the chat column is the card's outer width. */
export const MGCH_CARD_INSET_PX = 13

export interface ResultFrame {
  /** The frame's largest width in CSS pixels, before the column bound. */
  width: number
  /** Width over height, the media's own. */
  aspectRatio: number
}

export function resultFrame(media: { width: number; height: number }, maxHeightPx: number): ResultFrame {
  return { width: media.width * Math.min(1, maxHeightPx / media.height), aspectRatio: media.width / media.height }
}
