// The browser driver's layout vocabulary of checks.md (Harness: layout matrix, layout reads) for the gallery layout
// checks: the matrix cells, opening a cell with the app's own theme setting, the sidebar's resize stops and the drawer,
// readStyle, readLayout, readTextFit, and finding a band picture's drawn box in a capture
// (golden:mggl-contained-picture). Selection is by test ID only.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page } from '@playwright/test'
import axe from 'axe-core'
import { PNG } from 'pngjs'
import type { Box } from '../../../src/test/mggl-layout-judges'
import type { SeedAnswer, SeedRequest } from './mggl-daemon-entry'
import { GOLDENS } from './mggl-stack'

export type Theme = 'light' | 'dark'

export interface Cell {
  name: string
  width: number
  height: number
  theme: Theme
}

const SIZES = [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
]

/** The six cells of the layout matrix, `1440-light` to `390-dark`. */
export const CELLS: Cell[] = SIZES.flatMap((size) => (['light', 'dark'] as const).map((theme) => ({ name: `${size.width}-${theme}`, ...size, theme })))

export function cell(name: string): Cell {
  const found = CELLS.find((candidate) => candidate.name === name)
  if (!found) throw new Error(`no layout cell ${name}`)
  return found
}

/** Below this window width the sidebar is the off-canvas drawer. */
export const DRAWER_BELOW = 768

/** Opens `path` in `layout`'s window size and theme (the app's own theme setting, `tllm.theme`). */
export async function openIn(page: Page, layout: Cell, path: string): Promise<void> {
  await page.setViewportSize({ width: layout.width, height: layout.height })
  await page.emulateMedia({ colorScheme: layout.theme, reducedMotion: 'reduce' })
  await page.addInitScript((theme) => localStorage.setItem('tllm.theme', theme), layout.theme)
  await page.goto(path)
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark')), `${layout.name} theme`).toBe(layout.theme === 'dark')
}

/** Opens the sidebar drawer at a narrow window (`chat.sidebar.drawer.open`). */
export async function openDrawer(page: Page): Promise<void> {
  await page.getByTestId('chat.sidebar.drawer.open').click()
  await expect(page.getByTestId('chat.sidebar.toolbar')).toBeInViewport()
}

export type SidebarStop = 'narrowest' | 'widest'

/** Drags `chat.sidebar.resize` to its left or right stop, or opens the drawer below the drawer width; answers the
 *  sidebar toolbar's resulting width, so the build's own bounds are used. */
export async function sidebarAt(page: Page, layout: Cell, stop: SidebarStop): Promise<number> {
  if (layout.width < DRAWER_BELOW) {
    await openDrawer(page)
  } else {
    const handle = page.getByTestId('chat.sidebar.resize')
    const box = await boxOf(handle)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(stop === 'narrowest' ? 0 : layout.width - 1, box.y + box.height / 2, { steps: 12 })
    await page.mouse.up()
  }
  return (await boxOf(page.getByTestId('chat.sidebar.toolbar'))).width
}

/** readLayout: the border box in CSS pixels. */
export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox()
  if (!box) throw new Error(`${locator} has no box`)
  return box
}

export interface ReadStyle {
  borderColor: string
  backgroundColor: string
  color: string
  radius: string
  height: number
  appearance: string
}

/** readStyle: computed colours as sRGB `rgba(r, g, b, a)` (the engine's own conversion, through a canvas), corner
 *  radius, height and appearance. */
export function styleOf(locator: Locator): Promise<ReadStyle> {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('no 2d canvas')
    const srgb = (colour: string) => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = colour
      context.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
      return `rgba(${r}, ${g}, ${b}, ${a})`
    }
    const style = getComputedStyle(element)
    return {
      borderColor: srgb(style.borderTopColor),
      backgroundColor: srgb(style.backgroundColor),
      color: srgb(style.color),
      radius: style.borderTopLeftRadius,
      height: element.getBoundingClientRect().height,
      appearance: style.appearance || style.getPropertyValue('-webkit-appearance'),
    }
  })
}

/** readTextFit: every text inside the element is drawn whole (no ellipsis, nothing clipped by a box inside the
 *  element), and the element has a non-zero box. */
export function textFits(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const host = element.getBoundingClientRect()
    if (host.width === 0 || host.height === 0) return false
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const text = range.getBoundingClientRect()
      for (let box: Element | null = node.parentElement; box && element.contains(box); box = box.parentElement) {
        const style = getComputedStyle(box)
        if (style.display === 'none' || style.visibility === 'hidden') return false
        if (style.overflowX !== 'visible' && box.scrollWidth > box.clientWidth + 0.5) return false
        if (style.textOverflow === 'ellipsis' && box.scrollWidth > box.clientWidth + 0.5) return false
      }
      if (text.width === 0 || text.left < host.left - 0.5 || text.right > host.right + 0.5) return false
    }
    return true
  })
}

/** Whether a text inside the element is cut with an ellipsis. */
export function textEllipsised(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) =>
    [element, ...element.querySelectorAll('*')].some((box) => getComputedStyle(box).textOverflow === 'ellipsis' && box.scrollWidth > box.clientWidth + 0.5),
  )
}

/** readTextFit for a field's placeholder: its laid-out width fits the field's content box. */
export function placeholderFits(locator: Locator): Promise<boolean> {
  return locator.evaluate((field) => {
    if (!(field instanceof HTMLInputElement)) throw new Error('the search field is not an input')
    const style = getComputedStyle(field)
    const probe = document.createElement('span')
    probe.textContent = field.placeholder
    probe.style.font = style.font
    probe.style.letterSpacing = style.letterSpacing
    probe.style.position = 'absolute'
    probe.style.visibility = 'hidden'
    probe.style.whiteSpace = 'pre'
    document.body.appendChild(probe)
    const needed = probe.getBoundingClientRect().width
    probe.remove()
    // Chrome's clientWidth for an <input> already leaves out its padding, so the content box comes from the border box.
    const insets = ['borderLeftWidth', 'borderRightWidth', 'paddingLeft', 'paddingRight'] as const
    const content = insets.reduce((width, inset) => width - Number.parseFloat(style[inset]), field.getBoundingClientRect().width)
    return field.placeholder !== '' && needed <= content + 0.5
  })
}

export interface BandBounds {
  band_colours: Record<'top' | 'bottom' | 'left' | 'right', string>
  item: { width: number; height: number }
}

/** A band picture's description (goldens/<name>.bounds.json). */
export function bandBounds(name: string): BandBounds {
  return JSON.parse(readFileSync(join(GOLDENS, `${name}.bounds.json`), 'utf8')) as BandBounds
}

const BAND_DISTANCE = 60
const EDGE_INSET_PX = 3

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16)) as [number, number, number]
}

export interface DrawnPicture {
  /** The drawn picture's box in page CSS pixels: the bounding box of the band colours. */
  box: Box
  /** Each band colour lies along its own edge of that box; a cropped picture loses one. */
  bandsOnEdges: boolean
}

/** Finds the drawn band picture in a capture of `locator` (golden:mggl-contained-picture). */
export async function drawnPicture(locator: Locator, bounds: BandBounds): Promise<DrawnPicture> {
  const area = await boxOf(locator)
  const png = PNG.sync.read(await locator.screenshot({ animations: 'disabled' }))
  const bands = Object.entries(bounds.band_colours).map(([edge, hex]) => [edge, rgb(hex)] as const)
  const bandAt = (x: number, y: number): string | null => {
    const offset = (png.width * y + x) * 4
    const near = bands.find(([, colour]) => Math.hypot(png.data[offset] - colour[0], png.data[offset + 1] - colour[1], png.data[offset + 2] - colour[2]) <= BAND_DISTANCE)
    return near ? near[0] : null
  }
  let [left, top, right, bottom] = [png.width, png.height, -1, -1]
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      if (!bandAt(x, y)) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  if (right < 0) return { box: { x: area.x, y: area.y, width: 0, height: 0 }, bandsOnEdges: false }
  const midX = Math.round((left + right) / 2)
  const midY = Math.round((top + bottom) / 2)
  const bandsOnEdges =
    bandAt(midX, top + EDGE_INSET_PX) === 'top' &&
    bandAt(midX, bottom - EDGE_INSET_PX) === 'bottom' &&
    bandAt(left + EDGE_INSET_PX, midY) === 'left' &&
    bandAt(right - EDGE_INSET_PX, midY) === 'right'
  const scale = png.width / area.width
  return { box: { x: area.x + left / scale, y: area.y + top / scale, width: (right - left + 1) / scale, height: (bottom - top + 1) / scale }, bandsOnEdges }
}

/** The icon and the colour behind it in a capture of a button (flow:mggl-tile-menu-contrast): the colour behind is
 *  the median pixel, the icon the median of the pixels furthest in luminance from it. */
export async function iconColours(locator: Locator): Promise<{ icon: string; behind: string }> {
  const png = PNG.sync.read(await locator.screenshot({ animations: 'disabled' }))
  const pixels: [number, number, number][] = []
  for (let offset = 0; offset < png.data.length; offset += 4) pixels.push([png.data[offset], png.data[offset + 1], png.data[offset + 2]])
  const luminance = (p: [number, number, number]) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
  const sorted = [...pixels].sort((a, b) => luminance(a) - luminance(b))
  const behind = sorted[Math.floor(sorted.length / 2)]
  const byDistance = [...pixels].sort((a, b) => Math.abs(luminance(b) - luminance(behind)) - Math.abs(luminance(a) - luminance(behind)))
  const strokes = byDistance.slice(0, Math.max(1, Math.floor(pixels.length * 0.04)))
  const icon = [...strokes].sort((a, b) => luminance(a) - luminance(b))[Math.floor(strokes.length / 2)]
  const hex = (p: [number, number, number]) => `#${p.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
  return { icon: hex(icon), behind: hex(behind) }
}

/** The gallery seeder (mggl-daemon-entry.ts). */
export async function seed(request: SeedRequest): Promise<SeedAnswer> {
  const control = process.env.MGGL_CONTROL_ORIGIN
  if (!control) throw new Error('MGGL_CONTROL_ORIGIN is unset: run with playwright.mggl.config.ts')
  const answer = await fetch(`${control}/seed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })
  if (!answer.ok) throw new Error(`seeding answered ${answer.status} ${await answer.text()}`)
  return (await answer.json()) as SeedAnswer
}

export const BAND_ITEMS = [
  { name: 'band-1024x1024', file: 'band-1024x1024.png', type: 'image' as const },
  { name: 'band-2048x1024', file: 'band-2048x1024.png', type: 'image' as const },
  { name: 'band-768x1344', file: 'band-768x1344.png', type: 'image' as const },
  { name: 'band-1280x720', file: 'band-1280x720.mp4', type: 'video' as const },
]

/** Seeds the four band items into a new chat `title`, oldest first as flow:mggl-tile-shape lists them; answers their
 *  media IDs by name. */
export async function seedBands(title: string): Promise<Record<string, string>> {
  const { ids } = await seed({ chat: title, items: BAND_ITEMS.map((item) => ({ name: item.file, type: item.type })) })
  return Object.fromEntries(BAND_ITEMS.map((item, index) => [item.name, ids[index]]))
}

export function tileOf(page: Page, mediaId: string): Locator {
  return page.locator(`[data-testid="mggl.tile"][data-media-id="${mediaId}"]`)
}

/** An automated accessibility scan (axe-core, the project's dev dependency) of the element matching `selector`, at
 *  axe's default rule set: the IDs of the rules it violates. */
export async function accessibilityViolations(page: Page, selector: string): Promise<string[]> {
  await page.addScriptTag({ content: axe.source })
  return page.evaluate(async (scope) => {
    const runner = (window as unknown as { axe: { run(context: string): Promise<{ violations: { id: string }[] }> } }).axe
    return (await runner.run(scope)).violations.map((violation) => violation.id)
  }, selector)
}
