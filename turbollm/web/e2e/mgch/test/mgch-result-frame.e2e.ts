// measure:mgch-result-frame (MGCH-C-093.1 to MGCH-C-093.4): chat G holds three done results, card 0 the 1216 by 832
// image, card 1 the 832 by 1216 image, card 2 the 480 by 832 test-time video, all solid magenta. At 1440 by 900 and 390
// by 844 (device pixel ratio 1, light theme) each `mgch.result.frame` is compared with the reference formula
// width * min(1, max_height / height, column / width), with `value:mgch.result.max_height_px` from the spec and the
// column the assistant message's content width; the painted media must fill the frame and every pixel inside it must
// be magenta (no bars, no fill). Chrome's own video controls are hidden in the screenshot only, so they are not read
// as fill; pixels in the frame's rounded corners and its outermost sub-pixel edge are not read.
import { type Browser, expect, type Locator, type Page, test } from '@playwright/test'
import { PNG } from 'pngjs'
import { generate, newChat } from './mgch-daemon-api'
import { type Box, boxOf, largestCornerRadius, openChat, paintedMediaRect } from './mgch-page'
import { chatValue } from './mgch-spec-tables'

const SHOWN_DEADLINE_MS = 30_000
const MAGENTA = [255, 0, 255] as const
const CHANNEL_TOLERANCE = 8
const HIDE_NATIVE_VIDEO_CONTROLS = 'video::-webkit-media-controls { display: none !important; }'

const WINDOWS = { wide: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const
type WindowName = keyof typeof WINDOWS

interface Result {
  card: number
  media: 'mgch.result.image' | 'mgch.result.video'
  width: number
  height: number
}

const LANDSCAPE: Result = { card: 0, media: 'mgch.result.image', width: 1216, height: 832 }
const PORTRAIT: Result = { card: 1, media: 'mgch.result.image', width: 832, height: 1216 }
const PORTRAIT_VIDEO: Result = { card: 2, media: 'mgch.result.video', width: 480, height: 832 }

let chatG: string

test.beforeAll(async () => {
  chatG = await newChat('measure:mgch-result-frame')
  await generate(chatG, 'image', 'a landscape')
  await generate(chatG, 'image', 'a portrait')
  await generate(chatG, 'video', 'a portrait video')
})

/** The frame the reference formula gives for `result` in a column `column` px wide. */
function referenceFrame(result: Result, column: number): { width: number; height: number } {
  const width = result.width * Math.min(1, chatValue('mgch.result.max_height_px') / result.height, column / result.width)
  return { width, height: (width * result.height) / result.width }
}

async function openChatG(browser: Browser, window: WindowName): Promise<Page> {
  const page = await browser.newPage({ viewport: WINDOWS[window], deviceScaleFactor: 1 })
  await openChat(page, chatG, 'light')
  await expect(page.getByTestId('mgch.card')).toHaveCount(3, { timeout: SHOWN_DEADLINE_MS })
  await page.waitForFunction(() => {
    const images = Array.from(document.querySelectorAll<HTMLImageElement>('[data-testid="mgch.result.image"]'))
    const videos = Array.from(document.querySelectorAll<HTMLVideoElement>('[data-testid="mgch.result.video"]'))
    return images.length === 2 && images.every((image) => image.complete && image.naturalWidth > 0) && videos.length === 1 && videos[0].readyState >= 2
  }, undefined, { timeout: SHOWN_DEADLINE_MS })
  return page
}

/** The chat column: the content width of the assistant message holding the card. */
async function columnWidth(page: Page, result: Result): Promise<number> {
  const message = page.getByTestId('chat.message.assistant').filter({ has: page.getByTestId('mgch.card') }).nth(result.card)
  return message.evaluate((element) => {
    const style = getComputedStyle(element)
    return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  })
}

async function frameBox(page: Page, result: Result, criterion: string): Promise<Box> {
  const frame = page.getByTestId('mgch.card').nth(result.card).getByTestId('mgch.result.frame')
  await expect(frame, `${criterion} the result is shown in an mgch.result.frame`).toHaveCount(1, { timeout: SHOWN_DEADLINE_MS })
  return boxOf(frame)
}

/** Frame within 1 px of the reference, ratio kept, inside the column and the height bound. */
async function frameFollowsReference(page: Page, result: Result, criterion: string): Promise<Box> {
  const frame = await frameBox(page, result, criterion)
  const column = await columnWidth(page, result)
  const reference = referenceFrame(result, column)
  const at = `${result.width}x${result.height} in a ${column} px column: frame ${JSON.stringify(frame)}, reference ${JSON.stringify(reference)}`
  expect(Math.abs(frame.width - reference.width), `${criterion} frame width within 1 px of the reference, ${at}`).toBeLessThanOrEqual(1)
  expect(Math.abs(frame.height - reference.height), `${criterion} frame height within 1 px of the reference, ${at}`).toBeLessThanOrEqual(1)
  expect(Math.abs(frame.width - (frame.height * result.width) / result.height), `${criterion} the frame keeps the media's ratio within 1 px, ${at}`).toBeLessThanOrEqual(1)
  expect(frame.width, `${criterion} no wider than the column, ${at}`).toBeLessThanOrEqual(column + 0.5)
  expect(frame.height, `${criterion} no taller than max_height_px, ${at}`).toBeLessThanOrEqual(chatValue('mgch.result.max_height_px') + 0.5)
  return frame
}

/** The painted media equals the frame within 1 px on every side, and every pixel of the frame is magenta. */
async function mediaFillsFrame(page: Page, result: Result, frame: Box, criterion: string): Promise<void> {
  const card = page.getByTestId('mgch.card').nth(result.card)
  const painted = await paintedMediaRect(card.getByTestId(result.media))
  const sides = {
    left: painted.x - frame.x,
    top: painted.y - frame.y,
    right: painted.x + painted.width - (frame.x + frame.width),
    bottom: painted.y + painted.height - (frame.y + frame.height),
  }
  for (const [side, offset] of Object.entries(sides)) expect(Math.abs(offset), `${criterion} painted media ${JSON.stringify(painted)} meets the frame ${JSON.stringify(frame)} on the ${side}`).toBeLessThanOrEqual(1)
  const off = await offMagentaPixels(page, card.getByTestId('mgch.result.frame'))
  expect(off, `${criterion} every pixel inside the frame is magenta within ${CHANNEL_TOLERANCE} per channel (no bars or fill)`).toEqual([])
}

/** Pixels inside the frame (its outermost sub-pixel edge and rounded corners left out) that are not magenta, at most 5. */
async function offMagentaPixels(page: Page, frameElement: Locator): Promise<string[]> {
  await frameElement.scrollIntoViewIfNeeded()
  const frame = await boxOf(frameElement)
  const clip = { x: Math.ceil(frame.x), y: Math.ceil(frame.y), width: Math.floor(frame.x + frame.width) - Math.ceil(frame.x), height: Math.floor(frame.y + frame.height) - Math.ceil(frame.y) }
  const png = PNG.sync.read(await page.screenshot({ clip, style: HIDE_NATIVE_VIDEO_CONTROLS, animations: 'disabled', caret: 'hide' }))
  const corner = Math.ceil(await largestCornerRadius(frameElement))
  const off: string[] = []
  for (let y = 0; y < png.height && off.length < 5; y++) {
    for (let x = 0; x < png.width && off.length < 5; x++) {
      const inCornerX = x < corner || x >= png.width - corner
      const inCornerY = y < corner || y >= png.height - corner
      if (inCornerX && inCornerY) continue
      const at = (y * png.width + x) * 4
      const pixel = [png.data[at], png.data[at + 1], png.data[at + 2]]
      if (pixel.some((channel, index) => Math.abs(channel - MAGENTA[index]) > CHANNEL_TOLERANCE)) off.push(`(${x},${y}) rgb(${pixel.join(',')})`)
    }
  }
  return off
}

test('MGCH-C-093.1 measure:mgch-result-frame at a 1440 px window the 1216 by 832 image’s frame follows the reference: its own ratio, no wider than the column, no taller than max_height_px', async ({ browser }) => {
  const page = await openChatG(browser, 'wide')
  await frameFollowsReference(page, LANDSCAPE, 'MGCH-C-093.1')
})

test('MGCH-C-093.2 measure:mgch-result-frame the 832 by 1216 image is max_height_px tall at its ratio, the painted image equals its frame and every pixel in the frame is the image’s magenta, at 1440 and 390 px', async ({ browser }) => {
  for (const window of ['wide', 'phone'] as const) {
    const criterion = `MGCH-C-093.2 at ${WINDOWS[window].width} px`
    const page = await openChatG(browser, window)
    const frame = await frameFollowsReference(page, PORTRAIT, criterion)
    if (window === 'wide') expect(Math.abs(frame.height - chatValue('mgch.result.max_height_px')), `${criterion} max_height_px tall within 1 px`).toBeLessThanOrEqual(1)
    await mediaFillsFrame(page, PORTRAIT, frame, criterion)
    await page.close()
  }
})

test('MGCH-C-093.3 measure:mgch-result-frame at a 390 px window the 1216 by 832 image is no wider than the column at its ratio and the chat does not scroll sideways', async ({ browser }) => {
  const criterion = 'MGCH-C-093.3'
  const page = await openChatG(browser, 'phone')
  await frameFollowsReference(page, LANDSCAPE, criterion)
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(scrollWidth, `${criterion} the page is exactly the window wide`).toBe(WINDOWS.phone.width)
})

test('MGCH-C-093.4 measure:mgch-result-frame the 480 by 832 portrait video’s frame follows the same bounds and every pixel in it is magenta, at 1440 and 390 px', async ({ browser }) => {
  for (const window of ['wide', 'phone'] as const) {
    const criterion = `MGCH-C-093.4 at ${WINDOWS[window].width} px`
    const page = await openChatG(browser, window)
    const frame = await frameFollowsReference(page, PORTRAIT_VIDEO, criterion)
    await mediaFillsFrame(page, PORTRAIT_VIDEO, frame, criterion)
    await page.close()
  }
})
