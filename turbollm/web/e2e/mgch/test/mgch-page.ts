// The browser driver of the media-generation/chat checks (checks.md, Harness): open a chat in a theme, the page marker,
// console error collection, net-capture of every request the page makes (sent and failed), numbers in the browser's
// own format, an element's visible top (its first painted extent), the rectangle an image or video paints its media in,
// and countLoaders. UI is selected by test ID only.
import type { Locator, Page, Request } from '@playwright/test'

export type Theme = 'light' | 'dark'

/** The web UI's theme key (web/src/stores/ui.ts `THEME_KEY`). */
const THEME_KEY = 'tllm.theme'

/** Opens `/workspace/chat/<chatId>` with `theme` stored before any script of the page runs. */
export async function openChat(page: Page, chatId: string, theme: Theme = 'light'): Promise<void> {
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [THEME_KEY, theme])
  await page.goto(`/workspace/chat/${encodeURIComponent(chatId)}`)
}

/** Every console error and uncaught page error from now on. */
export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/** Sets a page-lifetime marker; a reload or a page that went blank and was rebuilt reads a different one. */
export async function setPageMarker(page: Page): Promise<string> {
  const marker = `mgch-${Date.now()}-${Math.random()}`
  await page.evaluate((value) => {
    ;(window as Window & { mgchPageMarker?: string }).mgchPageMarker = value
  }, marker)
  return marker
}

export function readPageMarker(page: Page): Promise<string | undefined> {
  return page.evaluate(() => (window as Window & { mgchPageMarker?: string }).mgchPageMarker)
}

/** One request the page made, sent or failed (DNS lookups are not visible to Playwright). */
export interface CapturedRequest {
  url: string
  failed: string | null
}

/** Net-capture: every request the page makes from now on, with its failure if it failed. */
export function captureRequests(page: Page): CapturedRequest[] {
  const captured: CapturedRequest[] = []
  const byRequest = new Map<Request, CapturedRequest>()
  page.on('request', (request) => {
    const entry = { url: request.url(), failed: null }
    byRequest.set(request, entry)
    captured.push(entry)
  })
  page.on('requestfailed', (request) => {
    const entry = byRequest.get(request)
    const failure = request.failure()?.errorText ?? 'failed'
    if (entry) entry.failed = failure
    else captured.push({ url: request.url(), failed: failure })
  })
  return captured
}

/** `count` in the browser's own number format (the format the media surfaces follow, MGCH-C-070.2). */
export function browserNumber(page: Page, count: number, maximumFractionDigits = 3): Promise<string> {
  return page.evaluate(([value, digits]) => new Intl.NumberFormat(navigator.language, { maximumFractionDigits: digits }).format(value), [count, maximumFractionDigits] as const)
}

/** The element's text with runs of white space made one space. */
export async function shownText(locator: Locator): Promise<string> {
  return (await locator.innerText()).replace(/\s+/g, ' ').trim()
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** The element's box in CSS pixels of the viewport. */
export async function boxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  })
}

/** The top edge of the element's first painted element (owner decision SF-4): one with a border, a background, a
 *  shadow, a replaced element (image, video, canvas, svg, form control) or one holding text, so a margin or padding
 *  hidden inside a wrapper is counted as space. */
export function visibleTop(locator: Locator): Promise<number> {
  return locator.evaluate((root) => {
    const REPLACED = new Set(['IMG', 'VIDEO', 'CANVAS', 'svg', 'INPUT', 'TEXTAREA', 'SELECT', 'HR', 'IFRAME', 'OBJECT', 'EMBED'])
    const transparent = (color: string) => color === 'transparent' || /rgba?\([^)]*,\s*0\)$/.test(color) || /\/\s*0\)$/.test(color)
    const paints = (element: Element, style: CSSStyleDeclaration) =>
      REPLACED.has(element.tagName) ||
      !transparent(style.backgroundColor) ||
      style.backgroundImage !== 'none' ||
      style.boxShadow !== 'none' ||
      (['Top', 'Right', 'Bottom', 'Left'] as const).some((side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 && !transparent(style.getPropertyValue(`border-${side.toLowerCase()}-color`)))
    let top = Number.POSITIVE_INFINITY
    const visit = (element: Element) => {
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return
      const rect = element.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0 && paints(element, style)) top = Math.min(top, rect.top)
      for (const node of Array.from(element.childNodes)) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          visit(node as Element)
          continue
        }
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue
        if (rect.width > 0 && rect.height > 0) top = Math.min(top, rect.top)
      }
    }
    visit(root)
    return top
  })
}

/** The rectangle an image or video paints its media in: its content box placed by `object-fit` and `object-position`
 *  with the media's natural size. */
export function paintedMediaRect(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const media = element as HTMLImageElement | HTMLVideoElement
    const naturalWidth = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth
    const naturalHeight = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight
    const style = getComputedStyle(media)
    const rect = media.getBoundingClientRect()
    const px = (value: string) => parseFloat(value) || 0
    const content = {
      x: rect.x + px(style.borderLeftWidth) + px(style.paddingLeft),
      y: rect.y + px(style.borderTopWidth) + px(style.paddingTop),
      width: rect.width - px(style.borderLeftWidth) - px(style.paddingLeft) - px(style.paddingRight) - px(style.borderRightWidth),
      height: rect.height - px(style.borderTopWidth) - px(style.paddingTop) - px(style.paddingBottom) - px(style.borderBottomWidth),
    }
    if (!naturalWidth || !naturalHeight || style.objectFit === 'fill') return content
    const contain = Math.min(content.width / naturalWidth, content.height / naturalHeight)
    const scaleByFit: Record<string, number> = {
      contain,
      cover: Math.max(content.width / naturalWidth, content.height / naturalHeight),
      none: 1,
      'scale-down': Math.min(1, contain),
    }
    const scale = scaleByFit[style.objectFit] ?? contain
    const width = naturalWidth * scale
    const height = naturalHeight * scale
    const [positionX, positionY] = style.objectPosition.split(' ')
    const offset = (position: string | undefined, free: number) => (position?.endsWith('%') ? (free * parseFloat(position)) / 100 : px(position ?? '50%'))
    return { x: content.x + offset(positionX ?? '50%', content.width - width), y: content.y + offset(positionY ?? '50%', content.height - height), width, height }
  })
}

/** The largest corner radius the element or anything inside it rounds with, in CSS pixels. */
export function largestCornerRadius(locator: Locator): Promise<number> {
  return locator.evaluate((root) => {
    let radius = 0
    for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
      const style = getComputedStyle(element)
      for (const corner of [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius]) radius = Math.max(radius, parseFloat(corner) || 0)
    }
    return radius
  })
}

/** countLoaders (checks.md, Harness): elements inside `scope` that load a URL. */
export function countLoaders(scope: Locator): Promise<number> {
  return scope.evaluate((root) => {
    const loading = root.querySelectorAll('img, picture source, video, audio, object, embed, iframe, frame, input[type="image"], svg image')
    const withBackgroundUrl = Array.from(root.querySelectorAll('*')).filter((element) => /url\(/.test(getComputedStyle(element).backgroundImage))
    return loading.length + withBackgroundUrl.length
  })
}
