import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page, type Route, test } from '@playwright/test'

// flow:mgen-settings-row-layout (MGEN-C-009.3, MGEN-C-009.4) in a real browser: jsdom computes no layout. The real app
// runs on the Vite dev server with every daemon request answered here by `page.route` (nothing reaches a daemon or any
// other host). At 1280 and at 390 CSS pixels it measures, in the same run, the General > Theme row
// (`settings.general.theme_row`) as the reference, then the backend row and the GPU sharing row of Settings > Media
// generation: each part's (`data-part="title|description|control"`, plan section 11.4 SettingRow) computed font size,
// weight, line height and colour, and its box within the row. The values are compared with the Theme row's, never with
// stored numbers. Control placement follows the General row at the same width (owner's clarify decision SF-3: at
// 390 px the checkbox follows the General row layout at the same width). Negative control: the shares row's title
// restyled to the description style fails the comparison.

const COMMON = join(import.meta.dirname, '..', '..', '..', 'specs', 'media-generation', 'common.md')
const WIDTHS = [1280, 390] as const
const MODES = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']

interface TextStyle {
  fontSize: string
  fontWeight: string
  lineHeight: string
  color: string
}

interface Box {
  left: number
  top: number
  right: number
  bottom: number
  height: number
}

interface Part {
  style: TextStyle
  box: Box
}

interface RowMeasure {
  content: Box
  parts: Record<string, Part>
  /** Whether the control is the last element of the row in document order. */
  controlIsLast: boolean
}

/** The control's place in its row: at the row's end, at its start, below the text. */
interface Placement {
  atEnd: boolean
  atStart: boolean
  belowText: boolean
}

function specString(key: string): string {
  const match = new RegExp(`^\\| \`string:${key.replace(/\./g, '\\.')}\` \\| (.+) \\|$`, 'm').exec(readFileSync(COMMON, 'utf8'))
  if (!match) throw new Error(`common.md has no string ${key}`)
  return match[1]
}

/** `measure` of checks.md: each part's computed text style and its box, and the row's content box. */
async function measure(row: Locator, parts: string[]): Promise<RowMeasure> {
  await expect(row).toBeVisible()
  return row.evaluate((element, names) => {
    const boxOf = (rect: DOMRect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, height: rect.height })
    const rowStyle = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    const content = {
      left: rect.left + Number.parseFloat(rowStyle.paddingLeft) + Number.parseFloat(rowStyle.borderLeftWidth),
      top: rect.top + Number.parseFloat(rowStyle.paddingTop),
      right: rect.right - Number.parseFloat(rowStyle.paddingRight) - Number.parseFloat(rowStyle.borderRightWidth),
      bottom: rect.bottom - Number.parseFloat(rowStyle.paddingBottom),
      height: rect.height,
    }
    const measured: Record<string, { style: { fontSize: string; fontWeight: string; lineHeight: string; color: string }; box: ReturnType<typeof boxOf> }> = {}
    for (const name of names) {
      const part = element.querySelector(`[data-part="${name}"]`)
      if (!part) throw new Error(`${element.getAttribute('data-testid')} has no data-part="${name}"`)
      const style = getComputedStyle(part)
      measured[name] = { style: { fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight, color: style.color }, box: boxOf(part.getBoundingClientRect()) }
    }
    const control = element.querySelector('[data-part="control"]')
    const all = [...element.querySelectorAll('*')]
    const controlIsLast = !!control && all.filter((node) => !control.contains(node) && node !== control).every((node) => node.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING)
    return { content, parts: measured, controlIsLast }
  }, parts)
}

function placement(row: RowMeasure): Placement {
  const control = row.parts.control.box
  const text = row.parts.description.box
  return {
    atEnd: Math.abs(control.right - row.content.right) <= 1,
    atStart: Math.abs(control.left - row.content.left) <= 1,
    belowText: control.top >= text.bottom - 1,
  }
}

function styles(row: RowMeasure, part: string): TextStyle {
  return row.parts[part].style
}

async function openSettings(page: Page, width: number, section: string): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await page.goto(`/settings?section=${section}`)
}

test.use({ deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce' })

for (const width of WIDTHS) {
  test(`MGEN-C-009.3 MGEN-C-009.4 at ${width} px the backend and GPU sharing rows use the General row's title and description styles and control placement, with the hint on one line under the title`, async ({ page }) => {
    await answerDaemon(page)
    await openSettings(page, width, 'general')
    const reference = await measure(page.getByTestId('settings.general.theme_row'), ['title', 'description', 'control'])
    await openSettings(page, width, 'media_generation')
    const backend = await measure(page.getByTestId('mgen.settings.backend_row'), ['title', 'description'])
    const sharesRow = page.getByTestId('mgen.settings.shares_gpu_row')
    const shares = await measure(sharesRow, ['title', 'description', 'control'])

    expect(styles(backend, 'title'), 'MGEN-C-009.4: backend row title style').toEqual(styles(reference, 'title'))
    expect(styles(backend, 'description'), 'MGEN-C-009.4: backend row description style').toEqual(styles(reference, 'description'))
    expect(styles(shares, 'title'), 'MGEN-C-009.4: shares row title style').toEqual(styles(reference, 'title'))
    expect(styles(shares, 'description'), 'MGEN-C-009.4: shares row description style').toEqual(styles(reference, 'description'))
    expect(placement(shares), 'MGEN-C-009.4 (SF-3): shares row control placement').toEqual(placement(reference))

    await expect(sharesRow.getByTestId('mgen.settings.shares_gpu_row.description')).toHaveText(specString('mgen.settings.shares_gpu_hint'))
    const title = shares.parts.title.box
    const hint = shares.parts.description.box
    expect(hint.top, 'MGEN-C-009.3: the hint starts below the title').toBeGreaterThanOrEqual(title.bottom - 0.5)
    expect(Math.abs(hint.left - title.left), 'MGEN-C-009.3: the hint starts at the title\'s left edge').toBeLessThanOrEqual(1)
    if (width === 1280) {
      const lineHeight = Number.parseFloat(shares.parts.description.style.lineHeight)
      expect(hint.height, 'MGEN-C-009.3: the hint is one line at 1280 px').toBeLessThan(lineHeight * 1.5)
      expect(placement(shares).atEnd, 'MGEN-C-009.3: the checkbox sits at the row\'s right content edge at 1280 px').toBe(true)
    }
    expect(shares.controlIsLast, 'MGEN-C-009.3: the checkbox is the last element of the row').toBe(true)
    await expect(sharesRow.locator('[data-part="control"]')).toHaveAttribute('data-testid', 'mgen.settings.shares_gpu')
  })
}

test('MGEN-C-009.4 negative control: the shares row title restyled to the description style fails the comparison', async ({ page }) => {
  await answerDaemon(page)
  await openSettings(page, 1280, 'general')
  const reference = await measure(page.getByTestId('settings.general.theme_row'), ['title', 'description', 'control'])
  await openSettings(page, 1280, 'media_generation')
  const sharesRow = page.getByTestId('mgen.settings.shares_gpu_row')
  await expect(sharesRow).toBeVisible()
  await sharesRow.evaluate((row) => {
    const title = row.querySelector<HTMLElement>('[data-part="title"]')
    const description = row.querySelector('[data-part="description"]')
    if (!title || !description) throw new Error('the shares row has no title or description part')
    const style = getComputedStyle(description)
    Object.assign(title.style, { fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight, color: style.color })
  })
  const restyled = await measure(sharesRow, ['title', 'description', 'control'])
  expect(styles(restyled, 'title'), 'the restyled title no longer matches the reference title').not.toEqual(styles(reference, 'title'))
})

async function answerDaemon(page: Page): Promise<void> {
  const handler = (route: Route) => {
    const url = new URL(route.request().url())
    const answer = daemonAnswer(url.pathname)
    if (typeof answer.body === 'string') return route.fulfill({ status: answer.status, contentType: answer.contentType, body: answer.body })
    return route.fulfill({ status: answer.status, json: answer.body })
  }
  await page.route('**/api/**', handler)
  await page.route('**/v1/**', handler)
  await page.route('**/healthz', handler)
}

function generationStatus() {
  return {
    availability: 'ready',
    modes: MODES,
    offered: ['comfyui'],
    backend: 'comfyui',
    phase: 'idle',
    hold_reason: null,
    queue_length: 0,
    queued: 0,
    running: null,
    model: null,
    storage: { total: { count: 0, bytes: 0 }, image: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 } },
    link: null,
    nsfw: { blur: false, classifier: { state: 'off', count: null, machine: null, forwarded: false } },
  }
}

function daemonAnswer(path: string): { status: number; body: unknown; contentType?: string } {
  const generation = generationStatus()
  const snapshot = { status: generation, availability: { state: 'ready', modes: MODES }, queue: { phase: 'idle', hold_reason: null, queued: 0, running: null, model: null, jobs: [] }, jobs: [] }
  if (path === '/api/v1/events') return { status: 200, contentType: 'text/event-stream', body: `event: mgen.snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }
  if (path === '/api/v1/auth/whoami') return { status: 200, body: { capabilities: ['models:use', 'models:load', 'config:read', 'config:write', 'media:generate'] } }
  if (path === '/api/v1/status') return { status: 200, body: { version: '1.0.0-test', engine: { id: 'llama', name: 'llama.cpp', state: 'running' }, model: null, bench: { running: false }, downloads: { active: 0 }, telemetryLevel: 'off', uptimeSec: 1, mediaGeneration: generation } }
  if (path === '/api/v1/settings') {
    return {
      status: 200,
      body: {
        idleTtlMinutes: 60,
        vramHeadroomMb: 1024,
        port: 6996,
        autoGenerateTitles: true,
        openBrowserOnStart: true,
        autoLoadOnStart: false,
        modelDefaults: { ctx: 8192, ngl: 99, imageMaxTokens: 0, maxTokens: 0 },
        telemetryLevel: 'off',
        lanBind: false,
        requireApiKey: true,
        comfyui: { enabled: true, url: 'http://127.0.0.1:8188', reverseGate: false, gatePath: '', startCommand: '', workingFolder: '' },
        gateway: { autoSwap: true, keepN: 1 },
        hfTokenSet: false,
        ghTokenSet: false,
        experimental: { memory: false },
        mediaGeneration: { backend: 'comfyui', sharesGpu: true, linkId: null, blurNsfw: false },
      },
    }
  }
  if (path === '/api/v1/settings/network') return { status: 200, body: { lanBind: false, lanUrl: '', hasApiKey: true, requireApiKey: true, isHost: true } }
  if (path === '/api/v1/media-generation/status') return { status: 200, body: generation }
  if (path === '/api/v1/media-generation/availability') return { status: 200, body: { state: 'ready', modes: MODES } }
  return { status: 404, body: { error: { code: 'not_found', category: 'not_found', message: 'not found', reason: 'not found' } } }
}
