// The test-side judges of the gallery's layout checks (checks.md flow:mggl-tile-shape, flow:mggl-viewer-fit,
// flow:mggl-tile-menu-contrast): ports of tools/reference/mggl_contain_fit.py, mggl_fit_judge.py and mggl_contrast.py,
// held to their vectors by mggl-layout-judges.test.ts. They judge what the browser measured; no production code uses
// them. `value:mggl.viewer.max_bar_px` is read from common.md's Values table, never typed here.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

const COMMON = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'media-generation', 'gallery', 'common.md')
const EDGE_TOLERANCE_PX = 0.5
const ASPECT_TOLERANCE_PX = 1
const MINIMUM_CONTRAST = 3

/** `value:mggl.viewer.max_bar_px` of common.md. */
export function maxBarPx(): number {
  const found = /^\| `value:mggl\.viewer\.max_bar_px` \| (\d+) \|/m.exec(readFileSync(COMMON, 'utf8'))
  if (!found) throw new Error('common.md has no value:mggl.viewer.max_bar_px')
  return Number(found[1])
}

/** Where a picture of `item`'s shape is drawn when scaled to fit inside `area` and centred (mggl_contain_fit). */
export function containFit(area: Size, item: Size): Box {
  const scale = Math.min(area.width / item.width, area.height / item.height)
  const width = item.width * scale
  const height = item.height * scale
  return { x: round((area.width - width) / 2), y: round((area.height - height) / 2), width: round(width), height: round(height) }
}

export interface FitVerdict {
  whole: boolean
  undistorted: boolean
  largestBar: number
  passes: boolean
}

/** mggl_fit_judge: the drawn picture lies inside its area, keeps the item's aspect ratio within 1 px, and in the
 *  viewer leaves no bar wider than `value:mggl.viewer.max_bar_px`. */
export function fitJudge(surface: 'tile' | 'viewer', area: Box, drawn: Box, item: Size): FitVerdict {
  const gaps = bars(area, drawn)
  const whole = gaps.every((gap) => gap >= -EDGE_TOLERANCE_PX)
  const undistorted = Math.abs(drawn.height - (drawn.width * item.height) / item.width) <= ASPECT_TOLERANCE_PX
  const largestBar = round(Math.max(...gaps))
  const passes = whole && undistorted && (surface === 'tile' || largestBar <= maxBarPx())
  return { whole, undistorted, largestBar, passes }
}

function bars(area: Box, drawn: Box): number[] {
  return [drawn.x - area.x, drawn.y - area.y, area.x + area.width - drawn.x - drawn.width, area.y + area.height - drawn.y - drawn.height]
}

/** mggl_contrast: the relative-luminance ratio of two `#rrggbb` colours, and whether it reaches 3 to 1. */
export function contrast(icon: string, behind: string): { ratio: number; passes: boolean } {
  const [lighter, darker] = [luminance(icon), luminance(behind)].sort((a, b) => b - a)
  const ratio = (lighter + 0.05) / (darker + 0.05)
  return { ratio: round(ratio), passes: ratio >= MINIMUM_CONTRAST }
}

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((index) => linear(Number.parseInt(hex.slice(index, index + 2), 16) / 255))
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function linear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

export interface ToolbarSplit {
  shown: string[]
  more: string[]
  search: { left: number; width: number }
}

const TOOLBAR_BUTTONS = ['collapse', 'new_chat', 'new_folder', 'import']

/** mggl_list_toolbar: the buttons that fit beside a search field of its minimum width, the rest (last first) behind
 *  More actions, whose button takes a slot. */
export function toolbarSplit(innerWidth: number, gap: number, buttonWidth: number, searchMinWidth: number): ToolbarSplit {
  const searchWidth = (kept: number) => innerWidth - (kept + (kept < TOOLBAR_BUTTONS.length ? 1 : 0)) * (buttonWidth + gap)
  let kept = 0
  for (let count = TOOLBAR_BUTTONS.length; count > 0; count--) {
    if (searchWidth(count) >= searchMinWidth) {
      kept = count
      break
    }
  }
  const shown = TOOLBAR_BUTTONS.slice(0, kept)
  return { shown, more: TOOLBAR_BUTTONS.slice(kept), search: { left: round(shown.includes('collapse') ? buttonWidth + gap : 0), width: round(searchWidth(kept)) } }
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}
