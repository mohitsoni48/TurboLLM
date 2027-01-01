// The viewer's media area (MGGL-C-067, MGGL-C-111): the item's own shape, its width capped at the item scaled to the
// height the viewer offers, so the whole item shows with no bar beside or below it. Once the column is measured the
// area is laid on whole pixels (wholePixelFrame), so the item's edges are drawn crisply rather than half-covered.
// Pure.

export interface MediaSize {
  width: number
  height: number
}

export interface ViewerFrame {
  /** The widest the area may be: the item's width scaled down to `maxHeightPx`, never up. */
  widthCapPx: number
  /** width / height of the item. */
  aspectRatio: number
}

export function viewerFrame(size: MediaSize, maxHeightPx: number): ViewerFrame {
  return { widthCapPx: size.width * Math.min(1, maxHeightPx / size.height), aspectRatio: size.width / size.height }
}

export interface PixelFrame {
  widthPx: number
  heightPx: number
  /** The left offset that centres the area in its column. */
  leftPx: number
}

/** The media area in whole pixels inside a column `columnPx` wide: as wide as the cap and the column allow, its
 *  height the item's shape at that width, centred. */
export function wholePixelFrame(frame: ViewerFrame, columnPx: number): PixelFrame {
  const widthPx = Math.max(1, Math.floor(Math.min(columnPx, frame.widthCapPx)))
  return { widthPx, heightPx: Math.max(1, Math.round(widthPx / frame.aspectRatio)), leftPx: Math.max(0, Math.floor((columnPx - widthPx) / 2)) }
}
