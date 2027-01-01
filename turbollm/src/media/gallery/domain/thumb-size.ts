// A thumbnail's size (MGGL-C-004.1, .2): longest side at most `value:mggl.thumb.max_side`, aspect kept, never
// enlarged, at least one pixel on each side.
import { GALLERY_VALUES } from './gallery-values'

export interface PictureSize {
  width: number
  height: number
}

export function thumbSize(source: PictureSize, maxSide: number = GALLERY_VALUES.thumbMaxSide): PictureSize {
  const longest = Math.max(source.width, source.height)
  if (longest <= maxSide) return { width: source.width, height: source.height }
  const scale = maxSide / longest
  return { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) }
}
